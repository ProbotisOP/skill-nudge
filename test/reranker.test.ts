import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_CONFIG } from "../src/config.js";
import { rerankWithStage2 } from "../src/reranker.js";
import type { MatchResult, NudgeConfig } from "../src/types.js";

function makeMatch(id: string, name: string, desc: string, score = 0.65): MatchResult {
  return {
    capability: {
      id,
      name,
      kind: "skill",
      scope: "global",
      platform: "shared",
      description: desc,
      positiveTriggers: [],
      negativeTriggers: [],
      keywords: [],
      sourcePath: `/tmp/${name}/SKILL.md`,
      invokeHint: `${name} skill`,
      contentHash: `hash-${id}`,
    },
    score,
    rawScore: 8,
    confidence: "hint",
    matchedTerms: [],
    negativeHits: [],
    reason: "lexical hit",
  };
}

function startMockServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => handler(req, Buffer.concat(chunks).toString("utf8"), res));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

describe("stage-2 reranker", () => {
  it("verifies true intent, rejects false positives, and strips hallucinated IDs via Ollama chat", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nudge-s2-"));
    const prevHome = process.env.SKILL_NUDGE_HOME;
    process.env.SKILL_NUDGE_HOME = tmp;

    const srv = await startMockServer((req, body, res) => {
      if (req.url === "/api/chat") {
        const parsed = JSON.parse(body) as { messages: Array<{ content: string }> };
        const text = parsed.messages[0]?.content ?? "";
        const reply = text.includes("create a short film on flying cars")
          ? {
              matches: [
                { id: "skill:lemo-opuscar", reason: "produces short films in code" },
                { id: "skill:hallucinated", reason: "should be stripped" },
              ],
            }
          : { matches: [] };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: { content: JSON.stringify(reply) } }));
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const cfg: NudgeConfig = {
        ...DEFAULT_CONFIG,
        stage2: { engine: "ollama", model: "qwen2.5:1.5b", baseUrl: srv.url, ollamaMode: "chat", timeoutMs: 1500 },
      };
      const candidates = [
        makeMatch("skill:broadcast", "Broadcast", "Post to social media everywhere"),
        makeMatch("skill:lemo-opuscar", "lemo-opuscar", "Direct and produce short films in code"),
      ];

      // False positive rejected cleanly -> empty matches
      const rejected = await rerankWithStage2(
        "i want a solution that can work everywhere with all skills",
        candidates,
        candidates,
        cfg,
      );
      assert.equal(rejected.usedStage2, true);
      assert.equal(rejected.matches.length, 0);

      // True positive approved and hallucinated ID stripped
      const accepted = await rerankWithStage2(
        "create a short film on flying cars",
        candidates,
        candidates,
        cfg,
      );
      assert.equal(accepted.usedStage2, true);
      assert.equal(accepted.matches.length, 1);
      assert.equal(accepted.matches[0]!.capability.id, "skill:lemo-opuscar");
      assert.equal(accepted.matches[0]!.reason, "produces short films in code");
    } finally {
      await srv.close();
      if (prevHome === undefined) delete process.env.SKILL_NUDGE_HOME;
      else process.env.SKILL_NUDGE_HOME = prevHome;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports Ollama local embeddings mode and fails open on HTTP errors", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nudge-s2-emb-"));
    const prevHome = process.env.SKILL_NUDGE_HOME;
    process.env.SKILL_NUDGE_HOME = tmp;

    let shouldFail = false;
    const srv = await startMockServer((req, body, res) => {
      if (shouldFail) {
        res.writeHead(500).end("error");
        return;
      }
      if (req.url === "/api/embed") {
        const parsed = JSON.parse(body) as { input: string[] };
        // Query vector [1, 0], Broadcast vector [0, 1] (orthogonal -> sim 0), Film vector [0.95, 0.31] (sim 0.95)
        const embeddings = parsed.input.map((t) => {
          if (t.startsWith("Broadcast:")) return [0, 1];
          if (t.startsWith("lemo-opuscar:")) return [0.95, 0.31];
          return [1, 0];
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ embeddings }));
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const cfg: NudgeConfig = {
        ...DEFAULT_CONFIG,
        stage2: { engine: "ollama", model: "nomic-embed-text", baseUrl: srv.url, ollamaMode: "embed", timeoutMs: 1500 },
      };
      const candidates = [
        makeMatch("skill:broadcast", "Broadcast", "Social syndication"),
        makeMatch("skill:lemo-opuscar", "lemo-opuscar", "Short films in code"),
      ];

      const emb = await rerankWithStage2("short film on flying cars", candidates, candidates, cfg);
      assert.equal(emb.usedStage2, true);
      assert.equal(emb.matches.length, 1);
      assert.equal(emb.matches[0]!.capability.id, "skill:lemo-opuscar");

      // Fail-open when provider returns 500
      shouldFail = true;
      const fallback = await rerankWithStage2("another prompt", candidates, [candidates[1]!], cfg);
      assert.equal(fallback.usedStage2, false);
      assert.equal(fallback.matches.length, 1);
      assert.equal(fallback.matches[0]!.capability.id, "skill:lemo-opuscar");
    } finally {
      await srv.close();
      if (prevHome === undefined) delete process.env.SKILL_NUDGE_HOME;
      else process.env.SKILL_NUDGE_HOME = prevHome;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
