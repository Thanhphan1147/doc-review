# Reading flow notes

Notes from the first pass on the phone reading flow. Short on purpose — this is the doc to test
the reader against.

## Where the reader starts

The list shows every markdown file in the docs directory, sorted by title, with its section
count, word count, version and last update. Opening a document lands on the head version.

## Gestures

- A quick swipe scrolls, exactly as it does in any reader.
- Press and hold on text selects the word under the finger.
- Keep holding and drag to extend the selection; lift to write the note.
- Holding a heading selects the whole section instead of the words in the heading.
- Dragging inside a heading stops at the end of the heading line.

## Open questions

1. Does a tap on an existing highlight reopen its note, or only a tap on the note itself?
2. What happens when a rollback leaves annotations on the rejected version? They stay with it.
3. Should the copy button include subheadings? Current answer: yes, the whole subtree.

## Colours

Normal text annotations and heading annotations are marked in two different colours so a glance
at a page shows which notes cover a whole section. Text marks use the accent; heading marks use
the amber from the palette.
