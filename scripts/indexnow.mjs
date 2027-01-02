/**
 * Ping IndexNow with incrementally changed sitemap URLs (stateless).
 * Usage: node scripts/indexnow.mjs [--all] [--dry-run]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./lib/rules.mjs";

export const KEY = "9b452bed33d7e445ba7d823531f08b38";
export const HOST = "justmcp.openany.si";
export const ORIGIN = `https://${HOST}`;
export const KEY_LOCATION = `${ORIGIN}/${KEY}.txt`;
export const CORE_FILE = "sitemap-core.xml";
export const FILES = [CORE_FILE, "sitemap-servers.xml", "sitemap-skills.xml", "sitemap-guides.xml"];
export const MAX_INCREMENTAL_URLS = 500;
export const BATCH_SIZE = 10000;

export function urlsFromXml(xml) {
  return [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]);
}

export function loadSitemaps(root = ROOT) {
  const all = [];
  let core = [];
  for (const file of FILES) {
    const full = path.join(root, "dist", file);
    if (!fs.existsSync(full)) {
      throw new Error(`Missing ${full}. Run npm run build first.`);
    }
    const urls = urlsFromXml(fs.readFileSync(full, "utf8"));
    if (file === CORE_FILE) core = [...new Set(urls)];
    all.push(...urls);
  }
  const dedupedAll = [...new Set(all)];
  return { core, all: dedupedAll, allSet: new Set(dedupedAll) };
}

export function isValidSha(value) {
  return typeof value === "string" && /^[0-9a-f]{7,40}$/i.test(value) && !/^0+$/.test(value);
}

export function readBeforeSha(env = process.env) {
  const eventPath = env.GITHUB_EVENT_PATH;
  if (!eventPath || !fs.existsSync(eventPath)) return null;
  try {
    const event = JSON.parse(fs.readFileSync(eventPath, "utf8"));
    const before = typeof event?.before === "string" ? event.before.trim() : "";
    return isValidSha(before) ? before : null;
  } catch {
    return null;
  }
}

export function defaultRunGit(args, root = ROOT) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function getChangedFiles(before, root = ROOT, runGit = defaultRunGit, log = console.log) {
  if (!isValidSha(before)) return null;
  let hasCommit = false;
  try {
    runGit(["cat-file", "-e", `${before}^{commit}`], root);
    hasCommit = true;
  } catch {
    hasCommit = false;
  }
  if (!hasCommit) {
    try {
      runGit(["fetch", "--depth=1", "origin", before], root);
    } catch (err) {
      log(`IndexNow: could not fetch before commit ${before.slice(0, 12)}: ${err?.message || err}`);
      return null;
    }
  }
  try {
    const out = runGit(["diff", "--name-only", before, "HEAD"], root);
    return out
      .split(/\r?\n/)
      .map((line) => line.trim().replaceAll("\\", "/"))
      .filter(Boolean);
  } catch (err) {
    log(`IndexNow: git diff failed for ${before.slice(0, 12)}..HEAD: ${err?.message || err}`);
    return null;
  }
}

export function diffJsonArrayByKey(beforeText, afterText, keyOf) {
  let beforeItems = [];
  let afterItems = [];
  try {
    if (beforeText) {
      const parsed = JSON.parse(beforeText);
      if (Array.isArray(parsed)) beforeItems = parsed;
    }
  } catch {
    beforeItems = [];
  }
  try {
    if (afterText) {
      const parsed = JSON.parse(afterText);
      if (Array.isArray(parsed)) afterItems = parsed;
    }
  } catch {
    return [];
  }
  const beforeMap = new Map();
  for (const item of beforeItems) {
    const key = keyOf(item);
    if (key) beforeMap.set(key, JSON.stringify(item));
  }
  const changed = [];
  for (const item of afterItems) {
    const key = keyOf(item);
    if (!key) continue;
    if (beforeMap.get(key) !== JSON.stringify(item)) changed.push(key);
  }
  return changed;
}

function readGitFile(before, relPath, root, runGit) {
  if (!isValidSha(before)) return "";
  try {
    return runGit(["show", `${before}:${relPath}`], root);
  } catch {
    return "";
  }
}

function isSiteWideFile(file) {
  if (file === "src/data/skills.json" || file === "src/data/imported-servers.json") return false;
  if (file.startsWith("src/data/skill-docs/")) return false;
  return (
    file.startsWith("src/") ||
    file.startsWith("public/") ||
    file === "data/categories.json" ||
    /^astro\.config\./.test(file)
  );
}

export function mapChangedFilesToUrls(files, { before = null, root = ROOT, runGit = defaultRunGit } = {}) {
  const candidates = [];
  let listingChanged = false;
  let siteWideChanged = false;

  const pushBoth = (enPath) => {
    candidates.push(`${ORIGIN}${enPath}`);
    candidates.push(`${ORIGIN}/zh${enPath}`);
  };

  for (const rawFile of files) {
    const file = rawFile.replaceAll("\\", "/");
    const serverMatch = file.match(/^servers\/([^/]+)\/([^/]+)\.json$/);
    if (serverMatch) {
      const [, owner, slug] = serverMatch;
      pushBoth(`/servers/${owner}/${slug}/`);
      listingChanged = true;
      continue;
    }

    const skillDocMatch = file.match(/^src\/data\/skill-docs\/([^/]+)\.md$/);
    if (skillDocMatch) {
      const [, slug] = skillDocMatch;
      pushBoth(`/skills/${slug}/`);
      listingChanged = true;
      continue;
    }

    if (file === "src/data/skills.json") {
      const full = path.join(root, file);
      if (fs.existsSync(full)) {
        const beforeText = readGitFile(before, file, root, runGit);
        const afterText = fs.readFileSync(full, "utf8");
        const slugs = diffJsonArrayByKey(beforeText, afterText, (item) =>
          typeof item?.slug === "string" ? item.slug : "",
        );
        for (const slug of slugs) pushBoth(`/skills/${slug}/`);
        if (slugs.length > 0) listingChanged = true;
      }
      continue;
    }

    if (file === "src/data/imported-servers.json") {
      const full = path.join(root, file);
      if (fs.existsSync(full)) {
        const beforeText = readGitFile(before, file, root, runGit);
        const afterText = fs.readFileSync(full, "utf8");
        const ids = diffJsonArrayByKey(beforeText, afterText, (item) =>
          typeof item?.owner === "string" && typeof item?.slug === "string" ? `${item.owner}/${item.slug}` : "",
        );
        for (const id of ids) pushBoth(`/servers/${id}/`);
        if (ids.length > 0) listingChanged = true;
      }
      continue;
    }

    if (isSiteWideFile(file)) {
      siteWideChanged = true;
    }
  }

  return {
    listingCandidates: [...new Set(candidates)],
    listingChanged,
    siteWideChanged,
  };
}

export function selectUrls({
  allFlag = false,
  sitemaps,
  before = null,
  changedFiles = null,
  mapped = null,
  maxUrls = MAX_INCREMENTAL_URLS,
}) {
  if (allFlag) {
    return { urls: sitemaps.all, reason: "all", matchedListings: [], includeCore: true, truncated: false };
  }
  if (!before) {
    return { urls: sitemaps.core, reason: "no-before-sha", matchedListings: [], includeCore: true, truncated: false };
  }
  if (changedFiles === null) {
    return {
      urls: sitemaps.core,
      reason: "git-diff-unavailable",
      matchedListings: [],
      includeCore: true,
      truncated: false,
    };
  }

  const info = mapped || { listingCandidates: [], listingChanged: false, siteWideChanged: false };
  const matchedListings = info.listingCandidates.filter((url) => sitemaps.allSet.has(url));
  const includeCore = info.listingChanged || info.siteWideChanged;
  const combined = [...new Set([...matchedListings, ...(includeCore ? sitemaps.core : [])])];

  let truncated = false;
  let urls = combined;
  if (combined.length > maxUrls) {
    urls = combined.slice(0, maxUrls);
    truncated = true;
  }

  const reason = info.listingChanged
    ? "incremental-listings"
    : info.siteWideChanged
      ? "incremental-site-code"
      : "incremental-no-site-changes";

  return { urls, reason, matchedListings, includeCore, truncated, uncappedCount: combined.length };
}

export async function submitUrls(urls, fetchImpl = fetch, log = console.log, error = console.error) {
  log("JustMCP is noindexed; skipping IndexNow");
  return { ok: true, status: 0 };
  let status = 0;
  for (let offset = 0; offset < urls.length; offset += BATCH_SIZE) {
    const urlList = urls.slice(offset, offset + BATCH_SIZE);
    const response = await fetchImpl("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host: HOST, key: KEY, keyLocation: KEY_LOCATION, urlList }),
    });
    status = response.status;
    log(`IndexNow HTTP ${response.status} for ${urlList.length} URLs`);
    if (!response.ok && response.status !== 202) {
      const text = await response.text();
      error(text.slice(0, 500));
      return { ok: false, status };
    }
  }
  return { ok: true, status };
}

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
  root = ROOT,
  runGit = defaultRunGit,
  fetchImpl = fetch,
  log = console.log,
  error = console.error,
} = {}) {
  log("JustMCP is noindexed; skipping IndexNow");
  return { exitCode: 0, urls: [] };

  const allFlag = argv.includes("--all");
  const dryRun = argv.includes("--dry-run");

  let sitemaps;
  try {
    sitemaps = loadSitemaps(root);
  } catch (err) {
    error(err?.message || String(err));
    return { exitCode: 1, urls: [] };
  }

  const before = allFlag ? null : readBeforeSha(env);
  if (!allFlag && !before) {
    log("IndexNow: no push event before SHA available; submitting core sitemap URLs only.");
  }

  const changedFiles = !allFlag && before ? getChangedFiles(before, root, runGit, log) : null;
  if (!allFlag && before && changedFiles === null) {
    log("IndexNow: falling back to core sitemap URLs only.");
  }

  const mapped =
    changedFiles !== null ? mapChangedFilesToUrls(changedFiles, { before, root, runGit }) : null;

  const selection = selectUrls({ allFlag, sitemaps, before, changedFiles, mapped });
  if (selection.truncated) {
    log(
      `IndexNow: incremental set has ${selection.uncappedCount} URLs; capping at ${MAX_INCREMENTAL_URLS}.`,
    );
  }

  log(
    `IndexNow [${selection.reason}] candidates ${selection.urls.length} of ${sitemaps.all.length} (listings: ${selection.matchedListings.length}, core: ${selection.includeCore ? sitemaps.core.length : 0})`,
  );

  if (selection.urls.length === 0) {
    log("No new URLs.");
    return { exitCode: 0, urls: [], selection };
  }

  if (dryRun) {
    log("IndexNow --dry-run (skipping POST):");
    for (const url of selection.urls) log(url);
    return { exitCode: 0, urls: selection.urls, selection, dryRun: true };
  }

  const result = await submitUrls(selection.urls, fetchImpl, log, error);
  if (!result.ok) return { exitCode: 1, urls: selection.urls, selection };
  return { exitCode: 0, urls: selection.urls, selection };
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  const { exitCode } = await main();
  process.exit(exitCode);
}
