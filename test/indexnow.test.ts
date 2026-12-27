import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  HOST,
  KEY,
  KEY_LOCATION,
  MAX_INCREMENTAL_URLS,
  ORIGIN,
  diffJsonArrayByKey,
  isValidSha,
  main,
  mapChangedFilesToUrls,
  readBeforeSha,
  selectUrls,
} from "../scripts/indexnow.mjs";

function makeTempSite(sitemaps) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "justmcp-indexnow-"));
  const dist = path.join(dir, "dist");
  fs.mkdirSync(dist, { recursive: true });
  const toXml = (urls) =>
    `<?xml version="1.0" encoding="UTF-8"?><urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`;
  fs.writeFileSync(path.join(dist, "sitemap-core.xml"), toXml(sitemaps.core || []));
  fs.writeFileSync(path.join(dist, "sitemap-servers.xml"), toXml(sitemaps.servers || []));
  fs.writeFileSync(path.join(dist, "sitemap-skills.xml"), toXml(sitemaps.skills || []));
  fs.writeFileSync(path.join(dist, "sitemap-guides.xml"), toXml(sitemaps.guides || []));
  return dir;
}

test("isValidSha accepts hex commit SHAs and rejects empty or all-zeros", () => {
  assert.equal(isValidSha("3bcf7f0"), true);
  assert.equal(isValidSha("3bcf7f0123456789abcdef0123456789abcdef01"), true);
  assert.equal(isValidSha("0000000000000000000000000000000000000000"), false);
  assert.equal(isValidSha(""), false);
  assert.equal(isValidSha("not-a-sha"), false);
});

test("readBeforeSha parses GITHUB_EVENT_PATH and ignores missing or zero before", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "justmcp-event-"));
  const validPath = path.join(dir, "push.json");
  const zeroPath = path.join(dir, "zero.json");
  const dispatchPath = path.join(dir, "dispatch.json");
  fs.writeFileSync(validPath, JSON.stringify({ before: "3bcf7f0123456789abcdef0123456789abcdef01" }));
  fs.writeFileSync(zeroPath, JSON.stringify({ before: "0000000000000000000000000000000000000000" }));
  fs.writeFileSync(dispatchPath, JSON.stringify({ ref: "refs/heads/main" }));

  assert.equal(readBeforeSha({ GITHUB_EVENT_PATH: validPath }), "3bcf7f0123456789abcdef0123456789abcdef01");
  assert.equal(readBeforeSha({ GITHUB_EVENT_PATH: zeroPath }), null);
  assert.equal(readBeforeSha({ GITHUB_EVENT_PATH: dispatchPath }), null);
  assert.equal(readBeforeSha({}), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("mapChangedFilesToUrls maps server and skill files to EN and ZH candidates", () => {
  const res = mapChangedFilesToUrls([
    "servers/cairncommons/lurkchan.json",
    "src/data/skill-docs/stripe-pay.md",
    "README.md",
  ]);
  assert.equal(res.listingChanged, true);
  assert.equal(res.siteWideChanged, false);
  assert.deepEqual(res.listingCandidates, [
    `${ORIGIN}/servers/cairncommons/lurkchan/`,
    `${ORIGIN}/zh/servers/cairncommons/lurkchan/`,
    `${ORIGIN}/skills/stripe-pay/`,
    `${ORIGIN}/zh/skills/stripe-pay/`,
  ]);
});

test("diffJsonArrayByKey returns only added or modified entries", () => {
  const before = JSON.stringify([
    { slug: "a", name: "A" },
    { slug: "b", name: "B" },
  ]);
  const after = JSON.stringify([
    { slug: "a", name: "A" },
    { slug: "b", name: "B2" },
    { slug: "c", name: "C" },
  ]);
  assert.deepEqual(diffJsonArrayByKey(before, after, (x) => x.slug), ["b", "c"]);
});

test("selectUrls filters out noindex/deleted listings, adds core, and caps large sets", () => {
  const core = [`${ORIGIN}/`, `${ORIGIN}/new/`];
  const servers = [
    `${ORIGIN}/servers/a/one/`,
    `${ORIGIN}/zh/servers/a/one/`,
    `${ORIGIN}/servers/b/two/`,
  ];
  const all = [...core, ...servers];
  const sitemaps = { core, all, allSet: new Set(all) };

  // Listing b/deleted is not in sitemap, a/one is in EN+ZH, b/two is EN-only
  const mapped = mapChangedFilesToUrls([
    "servers/a/one.json",
    "servers/b/two.json",
    "servers/b/deleted.json",
  ]);
  const sel = selectUrls({
    sitemaps,
    before: "3bcf7f0",
    changedFiles: ["servers/a/one.json", "servers/b/two.json", "servers/b/deleted.json"],
    mapped,
  });
  assert.equal(sel.reason, "incremental-listings");
  assert.deepEqual(sel.urls, [
    `${ORIGIN}/servers/a/one/`,
    `${ORIGIN}/zh/servers/a/one/`,
    `${ORIGIN}/servers/b/two/`,
    `${ORIGIN}/`,
    `${ORIGIN}/new/`,
  ]);

  // Site-wide code change does NOT resubmit all servers, only core
  const siteMapped = mapChangedFilesToUrls(["src/pages/index.astro", "astro.config.mjs"]);
  const siteSel = selectUrls({
    sitemaps,
    before: "3bcf7f0",
    changedFiles: ["src/pages/index.astro", "astro.config.mjs"],
    mapped: siteMapped,
  });
  assert.equal(siteSel.reason, "incremental-site-code");
  assert.deepEqual(siteSel.urls, core);

  // Non-site change (README/scripts) submits nothing
  const docMapped = mapChangedFilesToUrls(["README.md", "scripts/indexnow.mjs"]);
  const docSel = selectUrls({
    sitemaps,
    before: "3bcf7f0",
    changedFiles: ["README.md", "scripts/indexnow.mjs"],
    mapped: docMapped,
  });
  assert.equal(docSel.reason, "incremental-no-site-changes");
  assert.deepEqual(docSel.urls, []);

  // Cap enforcement
  const many = Array.from({ length: MAX_INCREMENTAL_URLS + 25 }, (_, i) => `${ORIGIN}/servers/o/s-${i}/`);
  const bigSitemaps = { core, all: [...core, ...many], allSet: new Set([...core, ...many]) };
  const bigSel = selectUrls({
    sitemaps: bigSitemaps,
    before: "3bcf7f0",
    changedFiles: many.map((_, i) => `servers/o/s-${i}.json`),
    mapped: { listingCandidates: many, listingChanged: true, siteWideChanged: false },
  });
  assert.equal(bigSel.truncated, true);
  assert.equal(bigSel.urls.length, MAX_INCREMENTAL_URLS);
});

test("main supports --dry-run, no-event fallback, --all, and stateless POST", async () => {
  const core = [`${ORIGIN}/`, `${ORIGIN}/new/`];
  const servers = [`${ORIGIN}/servers/a/one/`, `${ORIGIN}/servers/b/two/`];
  const root = makeTempSite({ core, servers });
  const eventPath = path.join(root, "event.json");
  fs.writeFileSync(eventPath, JSON.stringify({ before: "3bcf7f0" }));

  try {
    // 1. No event -> core only, --dry-run does not POST
    let fetchCalls = 0;
    const logs1 = [];
    const res1 = await main({
      argv: ["--dry-run"],
      env: {},
      root,
      fetchImpl: async () => {
        fetchCalls += 1;
        return { ok: true, status: 200, text: async () => "" };
      },
      log: (m) => logs1.push(m),
    });
    assert.equal(res1.exitCode, 0);
    assert.equal(fetchCalls, 0);
    assert.deepEqual(res1.urls, core);

    // 2. --all submits every sitemap URL
    const resAll = await main({
      argv: ["--all", "--dry-run"],
      env: {},
      root,
      log: () => {},
    });
    assert.equal(resAll.exitCode, 0);
    assert.deepEqual(resAll.urls, [...core, ...servers]);

    // 3. Push event POSTs only changed listing + core and does not create seo/indexnow-state.json
    let postedBody = null;
    const resPost = await main({
      argv: [],
      env: { GITHUB_EVENT_PATH: eventPath },
      root,
      runGit: (args) => {
        if (args[0] === "cat-file") return "";
        if (args[0] === "diff") return "servers/a/one.json\n";
        throw new Error(`Unexpected git args: ${args.join(" ")}`);
      },
      fetchImpl: async (_url, init) => {
        postedBody = JSON.parse(init.body);
        return { ok: true, status: 200, text: async () => "" };
      },
      log: () => {},
    });
    assert.equal(resPost.exitCode, 0);
    assert.equal(postedBody.host, HOST);
    assert.equal(postedBody.key, KEY);
    assert.equal(postedBody.keyLocation, KEY_LOCATION);
    assert.deepEqual(postedBody.urlList, [`${ORIGIN}/servers/a/one/`, ...core]);
    assert.equal(fs.existsSync(path.join(root, "seo/indexnow-state.json")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("getChangedFiles fetches shallow before-commit when missing and handles fetch failure gracefully", async () => {
  const calls = [];
  const { getChangedFiles } = await import("../scripts/indexnow.mjs");
  const files = getChangedFiles("3bcf7f0", "/tmp", (args) => {
    calls.push(args.join(" "));
    if (args[0] === "cat-file") throw new Error("missing");
    if (args[0] === "fetch") return "";
    if (args[0] === "diff") return "servers/a/one.json\nservers/b/two.json\n";
    throw new Error("unexpected");
  }, () => {});
  assert.deepEqual(files, ["servers/a/one.json", "servers/b/two.json"]);
  assert.deepEqual(calls, [
    "cat-file -e 3bcf7f0^{commit}",
    "fetch --depth=1 origin 3bcf7f0",
    "diff --name-only 3bcf7f0 HEAD",
  ]);

  const logs = [];
  const failed = getChangedFiles("3bcf7f0", "/tmp", (args) => {
    if (args[0] === "cat-file") throw new Error("missing");
    if (args[0] === "fetch") throw new Error("network error");
    throw new Error("unexpected");
  }, (m) => logs.push(m));
  assert.equal(failed, null);
  assert.ok(logs.some((l) => l.includes("could not fetch before commit")));
});
