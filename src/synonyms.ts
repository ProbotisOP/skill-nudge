export const STOPWORDS = new Set<string>([
  "a", "about", "above", "after", "again", "against", "all", "am", "an", "and", "any", "are",
  "as", "at", "be", "because", "been", "before", "being", "below", "between", "both", "but",
  "by", "can", "could", "did", "do", "does", "doing", "down", "during", "each", "few", "for",
  "from", "further", "get", "give", "good", "got", "great", "had", "has", "have", "having",
  "he", "help", "her", "here", "hers", "him", "his", "how", "i", "id", "if", "im", "in", "into",
  "is", "it", "its", "just", "know", "let", "like", "make", "me", "more", "most", "my", "need",
  "new", "nice", "no", "not", "now", "of", "off", "on", "once", "one", "only", "or", "other",
  "our", "out", "over", "own", "please", "put", "really", "right", "same", "see", "she",
  "should", "so", "some", "something", "still", "such", "take", "tell", "than", "that", "the",
  "their", "them", "then", "there", "these", "they", "thing", "think", "this", "those", "to",
  "too", "try", "under", "up", "us", "use", "using", "very", "want", "was", "way", "we", "well",
  "were", "what", "when", "where", "which", "while", "who", "why", "will", "with", "would",
  "you", "your", "build", "create", "add", "update", "change", "work", "file", "code", "app",
  "quick", "fast", "simple", "basic", "small", "big", "best", "better", "long", "little",
  "user", "users", "task", "tasks", "prompt", "prompts", "input", "output", "system", "agent", "agents",
  "mention", "mentioned", "without", "already", "ignore", "noise", "auto", "ask", "mean", "stuff",
  "hello", "world", "latest", "release", "notes", "check", "show", "run", "ran", "list", "info", "much",
  "issue", "issues", "open", "opened", "opening", "chat", "window", "anything", "anyth", "something",
  "somthing", "somth", "doesnt", "dosnt", "dont", "working", "works", "suggestion", "suggestions",
]);

export const CONVERSATIONAL_WORDS = new Set<string>([
  "yes", "yeah", "yep", "yup", "no", "nope", "nah", "ok", "okay", "k", "kk", "sure",
  "thanks", "thank", "thx", "ty", "cool", "nice", "great", "awesome", "perfect", "fine",
  "looks", "look", "sounds", "sound", "lgtm", "continue", "proceed", "ahead", "ship",
  "next", "done", "stop", "cancel", "wait", "hold", "nvm", "nevermind", "retry", "again",
  "pls", "plz", "please", "bro", "man", "hey", "hi", "hello", "yo",
]);

export const CONVERSATIONAL_SKIP_RE =
  /^(?:yes|yeah|yep|yup|no|nope|nah|ok|okay|k|sure|thanks|thank\s+you|thx|ty|cool|nice|great|awesome|perfect|sounds\s+good|looks\s+good|lgtm|continue|go\s+ahead|proceed|do\s+it|ship\s+it|next|done|stop|cancel|wait|hold\s+on|never\s*mind|nvm|retry|try\s+again|fix\s+(?:it|that)|why\??|what\??|huh\??)[!.?\s]*$/i;

const SYNONYM_GROUPS: string[][] = [
  ["ui", "ux", "frontend", "web", "webpage", "page", "website", "site", "landing", "layout", "css", "tailwind", "interface", "mockup", "prototype", "webdesign", "design", "component", "responsive", "hero", "styling"],
  ["animation", "animate", "animated", "motion", "transition", "keyframe", "framer", "gsap", "microinteraction", "interactive", "scroll", "parallax"],
  ["diagram", "flowchart", "architecture", "infographic", "illustration", "graphic", "visual", "visualize", "chart", "mermaid", "draw", "sketch", "whiteboard", "excalidraw", "canvas"],
  ["image", "icon", "thumbnail", "banner", "wallpaper", "artwork", "art", "picture", "photo", "portrait", "headshot", "avatar"],
  ["video", "film", "movie", "clip", "explainer", "youtube", "cinema", "render", "storyboard", "hyperframe"],
  ["audio", "podcast", "voice", "speech", "sound", "narrate", "narration", "aloud", "tts", "breath", "filler", "stutter", "recording"],
  ["test", "testing", "spec", "unit", "property", "fuzz", "fastcheck", "benchmark", "eval", "evaluate", "grade", "assert", "rubric", "regression"],
  ["security", "vulnerability", "threat", "breach", "cve", "pentest", "risk", "exploit", "attack", "hardening", "cyber", "cybersecurity"],
  ["deploy", "deployment", "ship", "publish", "worker", "cloudflare", "dns", "wrangler", "edge", "hosting"],
  ["research", "investigate", "investigation", "lookup", "source", "compare", "comparison", "landscape", "competitive", "deep"],
  ["scrape", "scraping", "crawl", "crawling", "spider", "extract", "fetch", "markdown"],
  ["browser", "chrome", "dom", "screenshot", "click", "console", "network", "har", "playwright", "verify", "selenium"],
  ["refactor", "simplify", "cleanup", "bloat", "deadcode", "dedupe", "consolidate", "cruft", "trim", "prune"],
  ["bug", "crash", "error", "rootcause", "rca", "postmortem", "incident", "broken", "failing", "diagnose", "debug", "debugging"],
  ["slow", "performance", "cpu", "gpu", "memory", "ram", "swap", "throttling", "fans", "vitals", "profiler", "latency"],
  ["write", "writing", "prose", "essay", "blog", "article", "draft", "copy", "humanize", "rewrite"],
  ["detect", "detector", "aiism", "watermark", "pangram", "burstiness"],
  ["story", "fiction", "novel", "chapter", "character", "worldbuilding", "plot", "narrative"],
  ["data", "dataset", "sql", "dax", "powerbi", "tableau", "dashboard", "metric", "kpi", "query", "database", "analytics", "bi"],
  ["brainstorm", "ideate", "creative", "divergent", "novel", "ideas", "naming"],
  ["critique", "redteam", "devil", "counterargument", "objection", "weakness", "stress", "debate", "council", "perspectives"],
  ["billing", "stripe", "subscription", "mrr", "revenue", "invoice", "refund", "customer", "payment"],
  ["social", "tweet", "twitter", "linkedin", "bluesky", "instagram", "broadcast", "syndicate", "crosspost", "bookmark"],
  ["music", "spotify", "playlist", "track", "song", "band", "artist"],
  ["paper", "arxiv", "academic", "ml", "llm", "research"],
  ["skill", "command", "plugin", "tool", "mcp", "workflow", "hook", "cli", "which", "picker", "forgotten"],
  ["memory", "recall", "remember", "history", "session", "knowledge", "cortex", "previous", "yesterday"],
  ["explain", "teach", "tutorial", "quiz", "fundamentals", "learn", "understand"],
];

export function stemToken(token: string): string {
  let t = token.toLowerCase();
  if (t.length <= 3) return t;
  // Common irregular/suffix normalizations kept deterministic and lightweight
  if (t.endsWith("ations") && t.length > 7) return t.slice(0, -6);
  if (t.endsWith("ation") && t.length > 6) return t.slice(0, -5);
  if (t.endsWith("ings") && t.length > 6) return t.slice(0, -4);
  if (t.endsWith("ing") && t.length > 5) {
    const base = t.slice(0, -3);
    return base.endsWith("at") || base.endsWith("iz") || base.endsWith("bl") ? `${base}e` : base;
  }
  if (t.endsWith("ies") && t.length > 4) return `${t.slice(0, -3)}y`;
  if (t.endsWith("ied") && t.length > 4) return `${t.slice(0, -3)}y`;
  if (t.endsWith("ers") && t.length > 5) return t.slice(0, -3);
  if (t.endsWith("ed") && t.length > 4 && !t.endsWith("eed")) return t.slice(0, -2);
  if (t.endsWith("es") && t.length > 4 && /(?:s|x|z|ch|sh)es$/.test(t)) return t.slice(0, -2);
  if (t.endsWith("s") && t.length > 3 && !t.endsWith("ss") && !t.endsWith("us") && !t.endsWith("is")) {
    return t.slice(0, -1);
  }
  return t;
}

export function tokenize(text: string): string[] {
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

  if (!expanded) return [];

  const out: string[] = [];
  for (const raw of expanded.split(/\s+/)) {
    if (raw.length < 2 || STOPWORDS.has(raw)) continue;
    const stemmed = stemToken(raw);
    if (stemmed.length >= 2 && !STOPWORDS.has(stemmed)) {
      out.push(stemmed);
    }
  }
  return out;
}

export function tokenizeRawWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9/-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

// Precompute stemmed synonym adjacency map once at module load
const SYNONYM_MAP: Map<string, string[]> = (() => {
  const map = new Map<string, Set<string>>();
  for (const group of SYNONYM_GROUPS) {
    const stemmedGroup = Array.from(new Set(group.map(stemToken).filter((w) => w.length >= 2)));
    for (const word of stemmedGroup) {
      let set = map.get(word);
      if (!set) {
        set = new Set<string>();
        map.set(word, set);
      }
      for (const other of stemmedGroup) {
        if (other !== word) set.add(other);
      }
    }
  }
  const result = new Map<string, string[]>();
  for (const [k, v] of map.entries()) {
    result.set(k, Array.from(v));
  }
  return result;
})();

export function expandQuerySynonyms(tokens: string[]): Map<string, { weight: number; source: string }> {
  const weights = new Map<string, { weight: number; source: string }>();
  for (const t of tokens) {
    weights.set(t, { weight: 1.0, source: t });
  }
  for (const t of tokens) {
    const neighbors = SYNONYM_MAP.get(t);
    if (!neighbors) continue;
    for (const n of neighbors) {
      if (!weights.has(n)) {
        weights.set(n, { weight: 0.26, source: t });
      }
    }
  }
  return weights;
}
