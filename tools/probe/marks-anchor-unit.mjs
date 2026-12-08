/* marks-anchor-unit.mjs — the anchoring contract, run in plain node against server/marks.js.

   This is the only genuinely novel code in Marginalia, so it is tested as a unit and not only through
   the browser: no rig, no Chrome, no server. It answers the spec's AC-1, AC-2, AC-3, AC-5 and the
   `keep` promise in seconds.

     node tools/probe/marks-anchor-unit.mjs        # exit 0 when every VERDICT passed

   Style follows the rest of the rig: print a verdict per contract, exit non-zero on any failure.
*/
import {
  makeSpanAnchor, reanchorSheet, briefLine, isOpen, resolveAnchor, foldMd, resolveFieldAnchor,
} from "../../server/marks.js";

let pass = 0;
let fail = 0;
const verdict = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  ok    ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`); }
};

const src = `# One Pager

The KCT a user pays for inference actually goes to the treasury, which means the
user is buying a **stake** in the network rather than a meter.

## Numbers

- Compute cost: 0.4 KCT per query
- Margin: 12%
`;

console.log("placing a mark");
const a = makeSpanAnchor(src, { quote: "the treasury" });
verdict("a plain quote lands on the exact offset", a.start === src.indexOf("the treasury") && a.how === "exact", JSON.stringify(a));

const b = makeSpanAnchor(src, { quote: "a stake in the network rather than a meter" });
verdict("a quote taken from the RENDERED paper spans source markup", b.how !== "orphaned" && b.confidence > 0.9, JSON.stringify(b));
verdict("and the span it records really covers those words", src.slice(b.start, b.end).replace(/\*\*/g, "").includes("stake in the network"), JSON.stringify(src.slice(b.start, b.end)));

console.log("\nAC-1 / AC-3 / AC-5 across a rewrite");
const marks = [
  { id: "m1", kind: "query", author: "human", status: "open", body: "why 12%?", anchor: makeSpanAnchor(src, { quote: "Margin: 12%" }) },
  { id: "m2", kind: "keep", author: "human", status: "open", body: "this clause is the pitch", anchor: makeSpanAnchor(src, { quote: "rather than a meter" }) },
  { id: "m3", kind: "objection", author: "human", status: "open", body: "wrong", anchor: makeSpanAnchor(src, { quote: "0.4 KCT per query" }) },
];

const rewritten = `# One Pager (v2)

An entirely new preamble nobody asked for, and a good deal of it, so that every offset
below it has moved by a number of characters.

The KCT a user pays for inference actually goes to the treasury, which means the user is
buying a **stake** in the network rather than a meter.

## Numbers

- Compute cost: 0.4 KCT per 100 queries
- Margin: 12%
`;
reanchorSheet(rewritten, marks);
const [m1, m2, m3] = ["m1", "m2", "m3"].map((id) => marks.find((x) => x.id === id));
verdict("AC-1 a mark survives a reflow above it", rewritten.slice(m1.anchor.start, m1.anchor.end) === "Margin: 12%", JSON.stringify(rewritten.slice(m1.anchor.start, m1.anchor.end)));
verdict("AC-1 and says exact, not 'close enough'", m1.anchor.how === "exact", m1.anchor.how);
verdict("AC-3 a keep whose clause survived reads exact", m2.anchor.how === "exact", m2.anchor.how);
verdict("AC-5 a changed line never silently vanishes", ["moved", "rewritten", "orphaned"].includes(m3.anchor.how), m3.anchor.how);

console.log("\nAC-2 the honest loss");
const gutted = rewritten.replace(" rather than a meter", "").replace("- Margin: 12%\n", "");
reanchorSheet(gutted, marks);
verdict("AC-2 a keep whose clause is deleted reports orphaned", m2.status === "orphaned" && m2.anchor.how === "orphaned", `${m2.status}/${m2.anchor.how}`);
verdict("AC-2 and still carries the words it was made of", m2.anchor.quote === "rather than a meter", m2.anchor.quote);
verdict("AC-2 an orphaned mark still counts as owed work", isOpen(m2));
reanchorSheet(rewritten, marks);
verdict("a mark comes back when the words come back", m2.status === "open" && m2.anchor.how === "exact", `${m2.status}/${m2.anchor.how}`);

console.log("\ngrown documents, duplicates and folds");
const q3 = "Compute cost: 0.4 KCT per query";
const freshMark = () => [{ id: "g", kind: "attention", author: "human", status: "open", body: "x", anchor: makeSpanAnchor(src, { quote: q3 }) }];
const where = (m, doc) => doc.slice(m.anchor.start, m.anchor.end);

// (a) the paper grows below the mark — nothing should move
const below = `${src}\n\n## Appendix\n\n${src}`;
const gmA = freshMark();
reanchorSheet(below, gmA);
verdict("a paper that grew below leaves the mark exactly where it was", where(gmA[0], below) === q3 && gmA[0].anchor.start === src.indexOf(q3), JSON.stringify(gmA[0].anchor.start));

// (b) the paper grows ABOVE the mark — the offset must move with the text, not stay at the old number
const above = `## Preamble\n\nA block inserted above everything, so every offset below it moves.\n\n${src}`;
const gmB = freshMark();
reanchorSheet(above, gmB);
verdict("a block inserted above moves the mark with its own text", where(gmB[0], above) === q3 && gmB[0].anchor.start === above.indexOf(q3), JSON.stringify([gmB[0].anchor.start, above.indexOf(q3)]));

// (c) a second copy of the line appears EARLIER in the paper. Nearest-offset alone would jump to the
// copy; the saved before/after context is what keeps the mark on the passage the human actually read
const dupDoc = "## Numbers (summary)\n\nCost first, then margin, one summary block.\n\n- Margin: 12%\n\n" + src;
const gmC = [{ id: "g", kind: "attention", author: "human", status: "open", body: "x", anchor: makeSpanAnchor(src, { quote: "Margin: 12%" }) }];
reanchorSheet(dupDoc, gmC);
verdict("a duplicate elsewhere does not steal the mark", gmC[0].anchor.start === dupDoc.lastIndexOf("Margin: 12%"), JSON.stringify([gmC[0].anchor.start, dupDoc.indexOf("Margin: 12%"), dupDoc.lastIndexOf("Margin: 12%")]));

const mdSrc = "This is **very** clearly *wrong*, and ~~older~~ text.\n";
const fa = makeSpanAnchor(mdSrc, { quote: "This is very clearly wrong, and older text." });
verdict("a rendered quote resolves against marked-up source", fa.how !== "orphaned" && fa.confidence > 0.9, JSON.stringify(fa));
verdict("foldMd keeps an index back to the source", foldMd("**abc**").text === "abc" && foldMd("**abc**").map[0] === 2, JSON.stringify(foldMd("**abc**")));

console.log("\nbookkeeping");
const bl = briefLine([
  { status: "open", kind: "objection", body: "this is stale", anchor: { quote: "0.4 KCT per query" } },
  { status: "open", kind: "query", body: "sourced?", anchor: { quote: "Margin: 12 percent" } },
  { status: "worked", kind: "keep", body: "gone from the line", anchor: { quote: "a clause nobody owes an answer about" } },
  { status: "orphaned", kind: "keep", body: "keep it", anchor: { quote: "rather than a meter", how: "orphaned" } },
]);
verdict("a sheet with a mark or two is quoted in the brief, not summarised", /3 OPEN MARKS: objection on “0\.4 KCT per query” — this is stale; query on “Margin: 12 percent” — sourced\?/.test(bl), JSON.stringify(bl));
verdict("  worked marks are absent, orphaned ones declared", !/a clause nobody owes/.test(bl) && /1 orphaned — the paper moved/.test(bl), JSON.stringify(bl));
verdict("  and an orphan is the kind it is, with the loss noted once, not listed twice", !/\d (orphaned|orphan)s?\b/.test(bl.replace(/\d+ orphaned — the paper moved/, "")) && bl.includes("keep on \u201crather than a meter\u201d"), JSON.stringify(bl));
const pile = briefLine(Array.from({ length: 40 }, (_, i) => ({ status: "open", kind: i % 2 ? "objection" : "query", body: `x${i}`, anchor: { quote: `quote number ${i} which is long enough to be a sentence` } })));
verdict("a pile falls back to counts, so one busy sheet cannot evict the desk", /40 OPEN MARKS: 20 objections, 20 queries/.test(pile) && pile.length < 90, JSON.stringify(pile));

const untouched = reanchorSheet(src, [{ id: "z", status: "open", anchor: makeSpanAnchor(src, { quote: "Numbers" }) }]);
verdict("an unchanged sheet is not re-searched at all", untouched.length === 0);

const memo = { turn: 4, headline: "h", assumptions: ["a"], questions: [{ asked: "where does the KCT go?", answered: null }] };
verdict("AC-7 a field anchor finds the question nobody answered", resolveFieldAnchor(memo, { type: "field", field: "questions", index: 0 }).text.includes("where does the KCT go"));
verdict("and reports orphaned when the memo moved on", resolveFieldAnchor(memo, { type: "field", field: "questions", index: 9 }).how === "orphaned");
verdict("an empty quote is orphaned, never a match at 0", resolveAnchor(src, { quote: "   " }).how === "orphaned");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
