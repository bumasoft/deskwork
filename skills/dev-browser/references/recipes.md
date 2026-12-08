# Recipes

These are the shapes that come up at a desk. Flags and helper names belong to whatever
`dev-browser --help` says is installed; the point of each recipe is the *sequence*, which does not
change.

## Check a local dev server, and catch what it prints

Console errors from pages you touch come back on stderr as `[page:NAME]` lines — this is usually the
whole answer to "why is the page blank".

```bash
dev-browser --headless -t 25 <<'EOF'
const page = await browser.getPage("dev");
const problems = [];
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") problems.push(`${m.type()}: ${m.text()}`); });
page.on("pageerror", (e) => problems.push(`uncaught: ${e.message}`));
await page.goto("http://localhost:5173", { timeout: 15000 });
await page.waitForLoad();
const root = await page.$eval("#root", (n) => n.children.length).catch(() => 0);
console.log(JSON.stringify({ url: page.url(), title: await page.title(), rootChildren: root, problems: problems.slice(0, 10) }));
(await page.shot({ name: "dev-root.png" })).path
EOF
cp ~/.dev-browser/v1/tmp/dev-root.png findings/dev-root.png
```

## A responsive sweep, with the evidence on the desk

One named page, resized and shot per width. Take a viewport shot (never derive click coordinates from
`fullPage`), and name each file after the width so the findings paper can cite them one by one.

```bash
mkdir -p findings/shots
dev-browser --headless -t 60 <<'EOF'
const page = await browser.getPage("sweep");
for (const w of [1440, 1024, 900, 768, 390]) {
  await page.setViewport({ width: w, height: 900, deviceScaleFactor: 1 });
  await page.goto("http://localhost:5173", { waitUntil: "domcontentloaded" });
  await page.waitForLoad();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1
    ? document.documentElement.scrollWidth : 0);
  const path = (await page.shot({ name: `w${w}.png` })).path;
  console.log(JSON.stringify({ w, horizontalOverflow: overflow, path }));
}
EOF
for w in 1440 1024 900 768 390; do cp ~/.dev-browser/v1/tmp/w$w.png findings/shots/w$w.png 2>/dev/null; done
```

In the paper, say which width broke and what the overflow measured — the image is the proof, not the
claim.

## Look at a page you have never seen, then act on it

```bash
dev-browser --headless <<'EOF'
const page = await browser.getPage("look");
await page.goto("https://example.com/pricing");
await page.waitForLoad();
(await page.snapshot({ interactive: true, track: "look" })).full   // first tracked call prints the tree
EOF
dev-browser --headless -e 'const p = await browser.getPage("look"); const y = await p.evaluate(() => [...document.querySelectorAll("h2")].map(h => h.textContent)); console.log(JSON.stringify(y)); p.url()'
```

Read the tree, find the ref, act, then ask for the *incremental* diff with the same track name and
the same options — that is the cheap way to prove the click did something.

## Extract a list as data, not as prose

```bash
dev-browser --headless <<'EOF'
const p = await browser.getPage("data");
await p.goto("https://news.ycombinator.com");
const rows = await p.$$eval(".athing .titleline > a", (as) => as.slice(0, 20).map((a) => ({ title: a.textContent, href: a.href })));
console.log(JSON.stringify(rows, null, 1));
EOF
```

Anything that prints as JSON on stdout you can pipe to a file and turn into a sheet on the desk. For
big output, `saveFile("rows.json", JSON.stringify(rows))` inside the script and read it back, or the
50k stdout cap will spill it to a temp path.

## Log into a site the human's way (only after they agreed)

`dev-browser chrome` launches their installed Chrome on a **dedicated profile** with the debugging
port on — the path for Google sign-ins and anything else that refuses automation-launched Chrome.
They sign in by hand once; the profile keeps it.

```bash
dev-browser chrome --profile work            # headed; the human signs in and you watch
dev-browser --connect -e 'await browser.listPages()'
dev-browser --connect <<'EOF'
const page = await browser.getPage("work");   // named pages persist across runs
await page.goto("https://app.example.com/dashboard");
({ url: page.url(), title: await page.title() })
EOF
```

Attach only ever touches the tabs you ask for and never closes their browser. Still: this is their
session. Ask each time, and say which tabs you used.

## Finish tidily

`dev-browser pages` lists what is open; `dev-browser stop` closes the browser you launched (the
profile, cookies and named pages stay on disk). A launched browser with no script for 30 minutes
closes itself; `--idle-timeout 0` keeps one alive across a long task.
