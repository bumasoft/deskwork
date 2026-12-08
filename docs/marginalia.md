# Marginalia — the margin, and the two pens

A chat message scrolls away. A mark does not. Marginalia is how you tell the assistant that a particular
sentence of a particular paper is wrong, unexplained, precious or worth a second look — without rewriting the
paper yourself, and without describing *where* the sentence is.

A mark is **one anchored sentence about one span of one sheet**. It is held in the desk's margin
(`.desk/marks.json`), never inside your file. It survives the paper being rewritten, because the desk
re-finds the span afterwards by its words and its context.

## The two pens

The margin has two hands in it, and the desk refuses to let either write with the other's pen.

| Pen | Kind | What it says | Written by |
| --- | --- | --- | --- |
| Red | **object** ✗ | *this is wrong — change it, or tell me why not* | you |
| Red | **ask** ? | *why this? what is this?* | you |
| Red | **keep** ★ | *do not lose this clause when you rewrite* | you |
| Red | **look here** ☞ | *read this closely; you owe me no answer yet* | you |
| Pencil | **doubt** ⌗ | *the assistant assumed, guessed or could not check this* | the assistant |

The assistant may close a mark, answer it, or decline it — but it can never write with the red pen, and it can
never rewrite a sentence you wrote. The API refuses both (403). Your words are yours; its job is to work them.

## Making a mark

1. Open a paper — a memo, a spec, a note, or anything in `findings/` or `output/`.
2. Select the sentence or clause you mean.
3. Let go of the mouse, or press <kbd>M</kbd> with the text selected. The pen popover appears over the
   selection.
4. Pick a pen, say it plainly in one sentence, and press **put it in the margin** (<kbd>⌘</kbd><kbd>↵</kbd>).

A mark with no sentence is refused: a blank mark tells the assistant nothing. On a memo you can also mark a
whole field — its headline, an assumption, an open item — which anchors to the field rather than to a span.

The mark shows as a coloured underline on the paper and as a row in the margin column, with your sentence
quoted. A sheet that owes marks wears a 🖊 on its cover, with the count.

## What happens next

| Status | Meaning |
| --- | --- |
| **open** | owed. It appears in the summoning brief, in the out-tray, and on the sheet's pen count. |
| **worked** | the assistant changed the paper because of it. |
| **answered** | it answered your question where the answer belongs — on the paper, not in a chat. |
| **declined** | it is not doing it, **with a line saying why**. A silent decline is not an option. |
| **seen** | a *look here* mark it has read. |
| **orphaned** | the paper moved and the span could not be found. The words still stand; settle it, or select the passage again and *put it back*. |

Every mark ends in one of those states. The turn memo counts what is still open **in your own words,
quoted from the margin file** — not from what the assistant claims it did. An answer you wrote that it never
acknowledged shows up as *awaiting* on the next memo, because an answer that was not read is not an answer.

## `keep` is a promise you can catch being broken

A **keep** mark is a clause that must survive a rewrite — a compatibility promise, a legal sentence, the one
line of the spec that is not negotiable. After the assistant rewrites the paper, the desk re-finds the clause
and reports one of three things:

- **kept** — still there.
- **rewritten** — the words changed.
- **gone** — it is not there any more.

Both of the last two appear on the memo, named against the sheet. If the assistant cannot honour a keep, it is
supposed to say so and leave the mark open rather than delete the clause quietly. The desk is what makes
quiet deletion visible.

## Doubts: the assistant's pencil

The assistant can mark its own uncertainty, but only when you ask it to. Two ways:

- **Per summoning** — tick **mark your doubts** beside the note box. It asks for a pencil mark beside every
  claim in the papers that it assumed, guessed or could not check.
- **By default** — Settings ▸ *Mark your doubts*, globally or for one desk. The box follows the desk's
  setting until you touch it for a summoning.

Ticking the box is not a promise that it wrote any; the memo says whether it did. A doubt names what would
settle it, which is the whole difference between a doubt and a shrug.

### An answered doubt is an instruction

When you answer a doubt, your sentence outranks anything the assistant guessed:

1. The answer is recorded in an append-only log on the mark, so it survives the assistant closing the mark
   afterwards. The margin always shows it in your words: *you settled it — your answer: “…”*.
2. The next summoning is told, and `desk.mjs marks --answers` quotes it. The assistant must build on your
   answer — not on its old assumption.
3. It closes the mark with `worked` and a note saying it used the answer. Doing so is how the desk learns it
   was read. A doubt that stays answered after a turn is counted against the assistant on the memo.

The desk also refuses a **second doubt on a clause you have already answered** (409, with your answer quoted
back). That is deliberate: the failure this margin exists to prevent is a spec rebuilt on an old guess after
you settled it.

## The out-tray

**🖊 out-tray** in the top bar gathers, across every desk, what is waiting on you: your marks, the answers the
assistant is holding, and memos you have not read. Oldest first, because what has waited longest is what you
most nearly missed.

Seeing a mark is not the same as settling it. A mark leaves the tray when it is settled — or when you delete
it, which erases your sentence with it. Unlike a sheet, a mark has no shelf.

## For contributors

The mechanism is small and documented where it lives:

- `docs/data-model.md` — the mark shape, anchors, and the append-only `answers[]`.
- `skills/deskwork-desk/references/api.md` — `POST /api/marks/add`, `/edit`, `/status`, `/delete`, and the
  `awaiting` field the margin derives.
- `server/marks.js` — anchor finding, confidence, and the keep re-check.
- `tools/probe/marks-probe.mjs` — the probe that fails when the margin stops being trustworthy.

The rule that everything else follows: **the human's sentence is never rewritten by the assistant, and a
clause the human asked to keep is never quietly deleted.**