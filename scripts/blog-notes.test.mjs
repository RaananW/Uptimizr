import assert from "node:assert/strict";
import { test } from "node:test";

import { firstSentence, parseChangelog, parseTag, prNumber, renderDigest } from "./blog-digest.mjs";
import { missingNoteReasons } from "./blog-notes-check.mjs";
import { docsFile, parseNote } from "./blog-notes.mjs";

const packages = new Map([
  ["@uptimizr/replay", { dir: "oss/packages/replay", released: true }],
  ["@uptimizr/demo", { dir: "oss/apps/demo", released: false }],
]);
const note = (frontmatter, body = "You can now do a thing.") =>
  parseNote(".blog-notes/x.md", `---\n${frontmatter}\n---\n\n${body}\n`, { packages });

test("a valid note parses, with any line endings", () => {
  const text =
    '---\nkind: feature\npackages: ["@uptimizr/replay"]\ndocs:\n  - /docs/quickstart/\n---\n\nHi.\n';
  for (const source of [text, text.replaceAll("\n", "\r\n")]) {
    const parsed = parseNote(".blog-notes/x.md", source, { packages });
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.kind, "feature");
    assert.deepEqual(parsed.packages, ["@uptimizr/replay"]);
    assert.equal(parsed.body, "Hi.");
  }
});

test("a note may list no packages, for changes that need no release", () => {
  assert.deepEqual(note("kind: fix\npackages: []\ndocs: [/docs/quickstart/]").errors, []);
});

test("each mistake in a note is reported", () => {
  const cases = [
    ["kind: feat\npackages: []\ndocs: [/docs/quickstart/]", /`kind` must be one of/],
    ["kind: fix\ndocs: [/docs/quickstart/]", /`packages` must be a list/],
    ['kind: fix\npackages: ["@uptimizr/nope"]\ndocs: [/docs/quickstart/]', /not a package/],
    ['kind: fix\npackages: ["@uptimizr/demo"]\ndocs: [/docs/quickstart/]', /private/],
    ["kind: fix\npackages: []\ndocs: []", /at least one docs page/],
    ["kind: fix\npackages: []\ndocs: [/docs/no-such-page/]", /no docs page at/],
    ["kind: fix\npackages: []\ndocs: [/docs/quickstart/]\npr: 3", /unknown field `pr`/],
    ["kind: [", /not valid YAML/],
  ];
  for (const [frontmatter, expected] of cases) {
    const { errors } = note(frontmatter);
    assert.equal(errors.length, 1, `${frontmatter}: ${errors.join("; ")}`);
    assert.match(errors[0], expected);
  }
  assert.match(note("kind: fix\npackages: []\ndocs: [/docs/quickstart/]", "").errors[0], /empty/);
  assert.match(parseNote("x.md", "Just text.", { packages }).errors[0], /no frontmatter/);
});

test("docs paths resolve to pages, index pages and anchors, and to nothing else", () => {
  assert.match(docsFile("/docs/quickstart/"), /quickstart\.mdx?$/);
  assert.match(docsFile("/docs/learn/"), /learn\/index\.mdx?$/);
  assert.match(docsFile("/docs/quickstart/#install"), /quickstart\.mdx?$/);
  for (const path of [
    "/docs/quickstart", // no trailing slash: the site would redirect
    "quickstart/",
    "https://www.uptimizr.com/docs/quickstart/",
    "/docs/../../../package/",
  ]) {
    assert.equal(docsFile(path), null, path);
  }
});

test("a user-visible change without a note gives a reason", () => {
  const changesets = {
    ".changeset/a.md": '---\n"@uptimizr/replay": minor\n---\n\nNew.',
    ".changeset/b.md": '---\n"@uptimizr/replay": patch\n---\n\nFix.',
    ".changeset/c.md": "---\n---\n\nNothing released.",
  };
  const reasons = (...changes) => missingNoteReasons(changes, (path) => changesets[path] ?? "");
  const page = "oss/apps/docs/src/content/docs/guides/new.mdx";

  assert.match(reasons(["A", ".changeset/a.md"])[0], /minor bump/);
  assert.match(reasons(["A", page])[0], /new docs page/);
  assert.deepEqual(reasons(["A", ".changeset/b.md"], ["A", ".changeset/c.md"], ["M", page]), []);
  assert.deepEqual(reasons(["A", ".changeset/a.md"], ["A", ".blog-notes/x.md"]), []);
  // Neither the README nor deleting used notes counts as adding one.
  assert.equal(reasons(["A", ".changeset/a.md"], ["M", ".blog-notes/README.md"]).length, 1);
  assert.equal(reasons(["A", ".changeset/a.md"], ["D", ".blog-notes/x.md"]).length, 1);
});

test("a changelog splits into entries without the dependency bumps", () => {
  const versions = parseChangelog(`# @uptimizr/x

## 1.1.0

### Minor Changes

- a58491b: Adds a thing. With detail
  on two lines.

  - a nested point

### Patch Changes

- 638f606: Fixes a thing.
- Updated dependencies [a58491b]
  - @uptimizr/replay@1.1.0

## 1.0.1

### Patch Changes

- @uptimizr/replay@1.0.11
`);
  assert.deepEqual(versions.get("1.1.0"), [
    { sha: "a58491b", text: "Adds a thing. With detail\non two lines.\n\n- a nested point" },
    { sha: "638f606", text: "Fixes a thing." },
  ]);
  assert.deepEqual(versions.get("1.0.1"), []);
});

test("small text helpers", () => {
  assert.equal(prNumber("fix(x): a thing (#458)"), "458");
  assert.equal(prNumber("fix(x): a thing like (#458) did"), null);
  assert.deepEqual(parseTag("@uptimizr/react@1.6.0"), {
    name: "@uptimizr/react",
    version: "1.6.0",
  });
  assert.deepEqual(parseTag("create-uptimizr@1.1.0"), {
    name: "create-uptimizr",
    version: "1.1.0",
  });
  assert.equal(
    firstSentence("Reads a `.glb` file\nor 1.5 of them. More."),
    "Reads a `.glb` file or 1.5 of them.",
  );
  assert.equal(firstSentence("Takes `a | b`"), "Takes `a \\| b`");
});

test("the draft groups notes by kind and lists the versions", () => {
  const shipped = (kind, body, pr) => ({
    kind,
    body,
    pr,
    docs: [{ title: "Session replay", path: "/docs/guides/replay/" }],
    versions: ["@uptimizr/replay@1.2.0"],
  });
  const draft = renderDigest({
    notes: [shipped("deprecation", "Old is going.", "2"), shipped("feature", "New is here.", "1")],
    releases: [
      {
        name: "@uptimizr/replay",
        version: "1.2.0",
        entries: [{ sha: "abc", text: "Adds new. More." }],
      },
      { name: "@uptimizr/react", version: "1.6.1", entries: [] },
    ],
  });
  assert.ok(draft.indexOf("### New") < draft.indexOf("### Breaking changes and deprecations"));
  assert.ok(!draft.includes("### Fixed"));
  assert.ok(
    draft.includes(
      "- New is here. Docs: [Session replay](/docs/guides/replay/). In `@uptimizr/replay@1.2.0` ([#1](https://github.com/RaananW/Uptimizr/pull/1))",
    ),
  );
  assert.match(draft, /\| `@uptimizr\/replay` \| \[1\.2\.0\]\(.*\) \| Adds new\. \|/);
  assert.ok(draft.includes("updated dependencies only: `@uptimizr/react@1.6.1`."));
});
