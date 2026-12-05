import crypto from "node:crypto";
import path from "node:path";
import { computeRootsFingerprint, discoverCapabilities } from "./discovery.js";
import { getDiscoveryRoots } from "./paths.js";
import { getNudgeDataDir, readJsonSafe, writeJsonAtomic } from "./storage.js";
import type { CapabilityIndex } from "./types.js";

const INDEX_VERSION = 2;

function getIndexCachePath(workspaceRoot: string): string {
  const key = crypto.createHash("sha256").update(path.normalize(workspaceRoot).toLowerCase()).digest("hex").slice(0, 12);
  return path.join(getNudgeDataDir(), "cache", `index-${key}.json`);
}

export function getOrBuildIndex(cwd: string, forceRebuild = false): CapabilityIndex {
  const { workspaceRoot, roots } = getDiscoveryRoots(cwd);
  const cachePath = getIndexCachePath(workspaceRoot);

  if (!forceRebuild) {
    const cached = readJsonSafe<CapabilityIndex | null>(cachePath, null);
    if (cached && cached.version === INDEX_VERSION && cached.workspaceRoot === workspaceRoot) {
      const currentFp = computeRootsFingerprint(roots);
      if (cached.fingerprint === currentFp) {
        return cached;
      }
    }
  }

  const { fingerprint, capabilities } = discoverCapabilities(cwd);
  const index: CapabilityIndex = {
    version: INDEX_VERSION,
    builtAt: Date.now(),
    workspaceRoot,
    fingerprint,
    capabilities,
  };

  try {
    writeJsonAtomic(cachePath, index);
  } catch {
    // Cache write failures must never break matching
  }

  return index;
}
