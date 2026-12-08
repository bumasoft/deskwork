# Keyboard, and the five shortcuts worth learning

DeskWork is built for a hand on the mouse and a hand on the keyboard. None of these are hidden modes; they
are the same actions as the buttons, for the moment when reaching for the mouse costs more than the action.

## The five that matter

| Keys | What it does |
| --- | --- |
| <kbd>⌘</kbd><kbd>↵</kbd> | **Summon** from the note box. On a bare desk it opens the box and puts the caret in it, so summoning never needs a click. In a commit message, it commits what is staged. In a mark's note, it puts the mark in the margin. |
| <kbd>M</kbd> | **Mark the selection.** Select a sentence in a paper, press <kbd>M</kbd>, pick a pen. |
| <kbd>←</kbd> <kbd>→</kbd> | **Walk the pile.** In the viewer, step to the paper above or below the one you are reading. |
| <kbd>⌥</kbd><kbd>←</kbd> <kbd>⌥</kbd><kbd>→</kbd> | **Switch desk.** The same sweep as the desk chip, without opening it. |
| <kbd>esc</kbd> | **Step back one level.** The pen, then the pile index, then the panel — one press closes one thing. |

## The whole list

### Writing and summoning

| Keys | Where | What it does |
| --- | --- | --- |
| <kbd>⌘</kbd><kbd>↵</kbd> | note box | summon with the note that is in the box |
| <kbd>↵</kbd> | note box | a new line — nothing is sent |
| <kbd>⌘</kbd><kbd>↵</kbd> | a mark's note | put the mark in the margin |
| <kbd>⌘</kbd><kbd>↵</kbd> | commit message | commit what is staged |
| <kbd>↵</kbd> | side chat | send |
| <kbd>⇧</kbd><kbd>↵</kbd> | side chat | a new line |
| <kbd>⌘</kbd><kbd>↵</kbd> | on a bare desk | open the note box and focus it |

### Reading

| Keys | Where | What it does |
| --- | --- | --- |
| <kbd>←</kbd> <kbd>→</kbd> | viewer | previous / next paper in the pile |
| <kbd>M</kbd> | viewer, with text selected | open the pen popover on that selection |
| <kbd>esc</kbd> | viewer | put the pen down, then close the pile index, then the paper |
| <kbd>Tab</kbd> <kbd>⇧</kbd><kbd>Tab</kbd> | any dialog | move inside it — focus is trapped, and returns where it came from |

### The desk

| Keys | What it does |
| --- | --- |
| <kbd>⌥</kbd><kbd>←</kbd> <kbd>⌥</kbd><kbd>→</kbd> | previous / next desk |
| <kbd>Delete</kbd> or <kbd>⌫</kbd> | take the focused sheet off the desk — the viewer's sheet, a picked set, or a focused card. It goes to the shelf, so this is reversible |
| <kbd>esc</kbd> | close the open menu, dialog or panel; fold the side chat; give the note box back |

### In the diff

| Keys | What it does |
| --- | --- |
| <kbd>↑</kbd> <kbd>↓</kbd> | step through changed files |
| <kbd>Home</kbd> <kbd>End</kbd> | first / last changed file |

## In a text field, the keys stay the field's

Every shortcut above stands down while you are typing in an input, a textarea, a select or anything
contenteditable — except <kbd>⌘</kbd><kbd>↵</kbd>, which is how you send from inside one. A key that fires
while you are writing a sentence is a bug, not a feature.

## On this documentation site

The docs have their own three, and they work on every page:

| Keys | What it does |
| --- | --- |
| <kbd>⌘</kbd><kbd>K</kbd> or <kbd>Ctrl</kbd><kbd>K</kbd> | open search |
| <kbd>/</kbd> | open search, when you are not typing |
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>↵</kbd> | move through results and open one |

The site has no cookies and no analytics. Its search index is a JSON file served with the pages, so searching
does not call anything.

## If a shortcut does nothing

The keys follow focus, and focus follows what you last touched. If <kbd>M</kbd> or <kbd>←</kbd> seems dead,
click the paper first — the viewer has to own the keyboard. If <kbd>⌘</kbd><kbd>↵</kbd> does not summon, the
assistant may still be working (the button reads **step back** then), or a dialog may be waiting for an answer;
<kbd>esc</kbd> is the way out of that.