import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MAX_RENAME_ATTEMPTS = 4;

export function getHomeDir(): string {
  return process.env.SKILL_NUDGE_TEST_HOME || os.homedir();
}

export function getNudgeDataDir(): string {
  return process.env.SKILL_NUDGE_HOME || path.join(getHomeDir(), ".skill-nudge");
}

export function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
}

export function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath: string, data: unknown): void {
  const parent = path.dirname(filePath);
  ensureDir(parent);
  const tmp = path.join(parent, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    for (let i = 0; i < MAX_RENAME_ATTEMPTS; i++) {
      try {
        fs.renameSync(tmp, filePath);
        return;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && i < MAX_RENAME_ATTEMPTS - 1) {
          // Busy-wait briefly for Windows file handle release without async overhead
          const end = Date.now() + 8 * (i + 1);
          while (Date.now() < end) {
            // spin
          }
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

export function readFileHeadSafe(filePath: string, maxBytes = 65536): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}
