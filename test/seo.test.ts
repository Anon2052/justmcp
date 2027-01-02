import assert from "node:assert/strict";
import test from "node:test";
import { robotsTxt } from "../src/lib/robots.ts";

test("robots.txt allows crawlers and does not publish the sitemap", () => {
  const body = robotsTxt("https://justmcp.openany.si");
  assert.match(body, /User-agent: \*\nAllow: \/\n/);
  for (const agent of ["Googlebot", "Bingbot", "GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-User", "PerplexityBot", "Google-Extended", "Applebot", "CCBot"]) {
    assert.match(body, new RegExp(`User-agent: ${agent}\\nAllow: /\\n`));
  }
  assert.equal(body.includes("Disallow:"), false);
  assert.doesNotMatch(body, /^Sitemap:/im);
  assert.equal(body.includes("sitemap-index.xml"), false);
});
