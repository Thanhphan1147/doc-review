import test from 'node:test';
import assert from 'node:assert/strict';
import { sectionContentRanges } from '../src/lib/textmap.js';

// A miniature section tree shaped like renderMarkdown's output:
//   title 0..60 (intro block before its first child)
//     summary 5..15 (leaf: paragraph + list)
//     what-changed 15..30 (no own content: sub-headings follow at once)
//       added 17..23 (leaf)
//       fixed 23..30 (leaf)
//     risks 30..60 (leaf)
const SECTIONS = [
  {
    id: 'title',
    startLine: 0,
    endLine: 60,
    children: [
      { id: 'summary', startLine: 5, endLine: 15, children: [] },
      {
        id: 'what-changed',
        startLine: 15,
        endLine: 30,
        children: [
          { id: 'added', startLine: 17, endLine: 23, children: [] },
          { id: 'fixed', startLine: 23, endLine: 30, children: [] },
        ],
      },
      { id: 'risks', startLine: 30, endLine: 60, children: [] },
    ],
  },
];

const BLOCKS = [
  { startLine: 2, start: 10, end: 100 }, // title intro paragraph (heading itself lives in the page header)
  { startLine: 5, start: 101, end: 107 }, // ## Summary (heading)
  { startLine: 7, start: 200, end: 300 }, // its paragraph
  { startLine: 10, start: 301, end: 420 }, // its list
  { startLine: 15, start: 421, end: 433 }, // ## What changed (heading)
  { startLine: 17, start: 434, end: 440 }, // ### Added (heading)
  { startLine: 19, start: 500, end: 620 }, // its list
  { startLine: 23, start: 621, end: 628 }, // ### Fixed (heading)
  { startLine: 25, start: 700, end: 800 }, // its list
  { startLine: 30, start: 801, end: 808 }, // ## Risks (heading)
  { startLine: 32, start: 900, end: 1000 }, // its paragraph
];

test('section content ranges cover a heading and blocks up to the first child heading', () => {
  const ranges = sectionContentRanges(SECTIONS, BLOCKS);
  assert.deepEqual(ranges, [
    { sectionId: 'title', start: 10, end: 100 }, // intro only: stops before ## Summary
    { sectionId: 'summary', start: 200, end: 420 }, // paragraph + list, no heading
    { sectionId: 'added', start: 500, end: 620 },
    { sectionId: 'fixed', start: 700, end: 800 },
    { sectionId: 'risks', start: 900, end: 1000 },
  ]);
});

test('a section with only sub-headings has no content range, so a parent swipe cannot swallow them', () => {
  const ranges = sectionContentRanges(SECTIONS, BLOCKS);
  assert.equal(ranges.some((r) => r.sectionId === 'what-changed'), false);
  // and no range spans a heading block or crosses into a child section
  const HEADING_LINES = [5, 15, 17, 23, 30];
  for (const r of ranges) {
    const headingsInside = BLOCKS.filter((b) => HEADING_LINES.includes(b.startLine));
    assert.equal(headingsInside.some((h) => h.start >= r.start && h.end <= r.end), false, `${r.sectionId} covers a heading`);
  }
  for (const [a, b] of [
    ['title', 'summary'],
    ['summary', 'added'],
    ['added', 'fixed'],
    ['fixed', 'risks'],
  ]) {
    const ra = ranges.find((r) => r.sectionId === a);
    const rb = ranges.find((r) => r.sectionId === b);
    assert.ok(ra.end < rb.start, `${a} ends before ${b} begins`);
  }
});

test('a parent section WITH its own intro paragraph is clamped to the intro, not its children', () => {
  const sections = [
    {
      id: 'parent',
      startLine: 0,
      endLine: 30,
      children: [
        { id: 'child-a', startLine: 10, endLine: 18, children: [] },
        { id: 'child-b', startLine: 18, endLine: 30, children: [] },
      ],
    },
  ];
  const blocks = [
    { startLine: 0, start: 0, end: 6 }, // # Parent (would be in the header for a title, an h2 otherwise)
    { startLine: 2, start: 50, end: 180 }, // intro paragraph
    { startLine: 4, start: 181, end: 260 }, // second intro block
    { startLine: 10, start: 300, end: 308 }, // ## Child A
    { startLine: 12, start: 400, end: 520 }, // its paragraph
    { startLine: 18, start: 521, end: 529 }, // ## Child B
    { startLine: 20, start: 600, end: 700 },
  ];
  const ranges = sectionContentRanges(sections, blocks);
  assert.deepEqual(ranges, [
    { sectionId: 'parent', start: 50, end: 260 },
    { sectionId: 'child-a', start: 400, end: 520 },
    { sectionId: 'child-b', start: 600, end: 700 },
  ]);
});

test('blocks without a start line or with missing children are tolerated', () => {
  const sections = [{ id: 'solo', startLine: 0, endLine: 10 }];
  const blocks = [
    { startLine: 0, start: 0, end: 4 },
    { startLine: null, start: null, end: null },
    { startLine: 3, start: 20, end: 40 },
  ];
  assert.deepEqual(sectionContentRanges(sections, blocks), [{ sectionId: 'solo', start: 20, end: 40 }]);
  assert.deepEqual(sectionContentRanges([], blocks), []);
});
