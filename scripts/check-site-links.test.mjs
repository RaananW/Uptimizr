import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { checkSites, parsePage } from "./check-site-links.mjs";

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "site-links-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Write a web build and a docs build, and check them together. */
function check(files) {
  for (const dir of ["web", "docs"]) mkdirSync(join(root, dir));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return checkSites([
    { dir: join(root, "web"), base: "" },
    { dir: join(root, "docs"), base: "/docs" },
  ]).problems;
}

test("accepts pages, files and anchors that exist, across both sites", () => {
  const problems = check({
    "web/index.html": `<h2 id="features">Features</h2><img src="/logo.svg" srcset="/logo.svg 1x, /logo.svg 2x">
      <a href="#features">a</a><a href="#">top</a><a href="/docs/guide/#set-up">b</a>
      <link rel="canonical" href="https://www.uptimizr.com/404/"><a href="/docs">c</a><a href="https://uptimizr.com/docs/guide">d</a>`,
    "web/logo.svg": "<svg/>",
    "docs/index.html": `<a href="guide/">a</a><a href="/">home</a><a href="/#features">b</a>`,
    "docs/guide/index.html": `<h2 id="set-up">Set up</h2><a href="../">up</a><a href="?q=1#set-up">c</a>`,
  });
  assert.deepEqual(problems, []);
});

test("reports a link to a page or file that was not built", () => {
  const problems = check({
    "web/index.html": `<a href="/docs/gone/">x</a><img src="/gone.png">`,
    "docs/index.html": `<a href="/quickstart/">missing the /docs base</a>`,
  });
  assert.deepEqual(
    problems.map(({ page, link, reason }) => [page, link, reason]),
    [
      ["/", "/docs/gone/", "no such page or file"],
      ["/", "/gone.png", "no such page or file"],
      ["/docs/", "/quickstart/", "no such page or file"],
    ],
  );
});

test("reports a missing anchor, on the same page and on another one", () => {
  const problems = check({
    "web/index.html": `<a href="#nope">x</a><a href="/docs/#also-nope">y</a>`,
    "docs/index.html": `<h1 id="_top">Docs</h1>`,
  });
  assert.deepEqual(
    problems.map(({ link, reason }) => [link, reason]),
    [
      ["#nope", 'no element with id "nope"'],
      ["/docs/#also-nope", 'no element with id "also-nope"'],
    ],
  );
});

test("leaves other sites and non-http links alone", () => {
  const problems = check({
    "web/index.html": `<a href="https://demo.uptimizr.com/x">x</a><a href="mailto:a@example.com">m</a>
      <a href="https://github.com/x/y#readme">g</a><img src="data:image/png;base64,AAAA">`,
  });
  assert.deepEqual(problems, []);
});

test("reads entities, encoded fragments and quoting, and skips comments and scripts", () => {
  const page = parsePage(`<!-- <a href="/commented"> --><script src="/a.js">'<a href="/s">'</script>
    <a title="1 > 0" href='/x?a=1&amp;b=2'>x</a><h2 id="caf&#233;">c</h2><a href=/bare>y</a>`);
  assert.deepEqual(page.links, ["/a.js", "/x?a=1&b=2", "/bare"]);
  assert.deepEqual([...page.ids], ["café"]);

  const problems = check({
    "web/index.html": `<h2 id="café">c</h2><a href="#caf%C3%A9">x</a>`,
  });
  assert.deepEqual(problems, []);
});

test("ignores links in comments, scripts and styles, however they are closed", () => {
  const { links } = parsePage(`<a href="/1">a</a>
    <!-- <a href="/no"> <!-- <a href="/no"> --><a href="/2">b</a><!--><a href="/3">c</a>
    <SCRIPT type="module">"<!--"; "<a href='/no'>"; "</a>"</Script ><a href="/4">d</a>
    <style>/* <a href="/no"> */</style><a href="/5">e</a> 1 < 2 <a href="/6">f</a>
    <script>"<a href='/no'>"</script><!-- never closed <a href="/no">`);
  assert.deepEqual(links, ["/1", "/2", "/3", "/4", "/5", "/6"]);
  assert.deepEqual(parsePage(`<script>"<a href='/no'>"`).links, []);
});

test("a broken link in a comment or script doesn't fail the check", () => {
  const problems = check({
    "web/index.html": `<!-- <a href="/gone"> --><script>const s = '<a href="#gone">';</script>`,
  });
  assert.deepEqual(problems, []);
});
