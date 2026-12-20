import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const requireFromHere = createRequire(import.meta.url);
const {
  createEmptyVisibleTextIndex,
  buildVisibleTextIndex,
  ensureAllTexts,
  charIndexToNodeOffset,
  lookupVisibleCharIndex,
  sliceVisibleTexts,
  computePageCharRange,
} = requireFromHere('./visibleTextIndex.ts') as typeof import('./visibleTextIndex');

type FakeTextNode = { length: number; textContent: string | null };

function makeNode(text: string): FakeTextNode {
  return { length: text.length, textContent: text };
}

describe('visibleTextIndex', () => {
  it('builds prefix-sum offsets lazily without empty nodes', () => {
    const empty1 = makeNode('');
    const n1 = makeNode('如是');
    const empty2 = makeNode('');
    const n2 = makeNode('我聞。');
    const n3 = makeNode('一時佛');

    const index = buildVisibleTextIndex([empty1, n1, empty2, n2, n3]);

    assert.equal(index.totalVisibleChars, 8);
    assert.deepEqual(index.visibleTextNodes, [n1, n2, n3]);
    assert.deepEqual(index.nodeStartOffsets, [0, 2, 5]);
    assert.equal(index.allTextsBuilt, false);
    assert.equal(index.allTexts, '');

    const allTexts = ensureAllTexts(index);
    assert.equal(allTexts, '如是我聞。一時佛');
    assert.equal(index.allTextsBuilt, true);
    assert.equal(index.allTexts, '如是我聞。一時佛');

    // Empty nodes are not indexed.
    assert.equal(lookupVisibleCharIndex(index, empty1, 0), -1);
    assert.equal(lookupVisibleCharIndex(index, empty2, 0), -1);
  });

  it('maps every charIndex to exact node/offset and back in O(1)', () => {
    const n1 = makeNode('A');
    const n2 = makeNode('BCDE');
    const n3 = makeNode('FG');
    const index = buildVisibleTextIndex([n1, n2, n3]);

    const expected: Array<[FakeTextNode, number]> = [
      [n1, 0],
      [n2, 0],
      [n2, 1],
      [n2, 2],
      [n2, 3],
      [n3, 0],
      [n3, 1],
    ];

    for (let i = 0; i < expected.length; i++) {
      const [expNode, expOffset] = expected[i];
      const mapped = charIndexToNodeOffset(index, i);
      assert.equal(mapped.node, expNode);
      assert.equal(mapped.offset, expOffset);
      assert.equal(lookupVisibleCharIndex(index, expNode, expOffset), i);
    }

    assert.equal(lookupVisibleCharIndex(index, makeNode('A'), 0), -1);
    assert.equal(lookupVisibleCharIndex(index, n2, -1), -1);
    assert.equal(lookupVisibleCharIndex(index, n2, 4), -1);

    assert.throws(() => charIndexToNodeOffset(index, -1), RangeError);
    assert.throws(() => charIndexToNodeOffset(index, index.totalVisibleChars), RangeError);
  });

  it('handles empty index safely', () => {
    const empty = createEmptyVisibleTextIndex<FakeTextNode>();
    assert.equal(empty.totalVisibleChars, 0);
    assert.equal(ensureAllTexts(empty), '');
    assert.equal(sliceVisibleTexts(empty, 0, 0), '');
    assert.throws(() => charIndexToNodeOffset(empty, 0), RangeError);
    assert.equal(
      computePageCharRange({
        page: 1,
        pageCount: 1,
        totalVisibleChars: 0,
        pageWidth: 400,
        pageCharRanges: [null],
        findBoundary: () => {
          throw new Error('Should not be called');
        },
      }),
      null,
    );
  });

  it('slices inclusive ranges lazily and guards invalid bounds', () => {
    const index = buildVisibleTextIndex([makeNode('如是'), makeNode('我聞'), makeNode('一時')]);

    assert.equal(index.allTextsBuilt, false);
    assert.equal(sliceVisibleTexts(index, 1, 4), '是我聞一');
    assert.equal(index.allTextsBuilt, true);
    assert.equal(sliceVisibleTexts(index, 0, 100), '如是我聞一時');
    assert.equal(sliceVisibleTexts(index, -1, 2), '');
    assert.equal(sliceVisibleTexts(index, 3, 2), '');
    assert.equal(sliceVisibleTexts(index, 6, 6), '');
  });

  it('computes page char ranges and reuses adjacent cached boundaries without binary search', () => {
    // Pages: page 1 -> [0, 3], page 2 -> [4, 7], page 3 -> [8, 11]
    const pageCharRanges: Array<[number, number] | null> = [null, null, null];
    const boundaryCalls: Array<[number, number, number]> = [];
    const findBoundary = (binBoundary: number, left: number, right: number): number => {
      boundaryCalls.push([binBoundary, left, right]);
      if (binBoundary === 100) return 3;
      if (binBoundary === 200) return 7;
      throw new Error(`Unexpected boundary ${binBoundary}`);
    };

    // Page 1 searches only its end boundary.
    assert.deepEqual(
      computePageCharRange({ page: 1, pageCount: 3, totalVisibleChars: 12, pageWidth: 100, pageCharRanges, findBoundary }),
      [0, 3],
    );
    assert.deepEqual(boundaryCalls, [[100, 0, 11]]);

    // Cached page 1 returns immediately with zero boundary calls.
    boundaryCalls.length = 0;
    assert.deepEqual(
      computePageCharRange({ page: 1, pageCount: 3, totalVisibleChars: 12, pageWidth: 100, pageCharRanges, findBoundary }),
      [0, 3],
    );
    assert.equal(boundaryCalls.length, 0);

    // Page 3 searches only its start boundary (last page ends at totalVisibleChars - 1).
    assert.deepEqual(
      computePageCharRange({ page: 3, pageCount: 3, totalVisibleChars: 12, pageWidth: 100, pageCharRanges, findBoundary }),
      [8, 11],
    );
    assert.deepEqual(boundaryCalls, [[200, 0, 11]]);

    // Page 2 reuses BOTH cached neighbors (page 1 end + 1, page 3 start - 1) in O(1)!
    boundaryCalls.length = 0;
    assert.deepEqual(
      computePageCharRange({ page: 2, pageCount: 3, totalVisibleChars: 12, pageWidth: 100, pageCharRanges, findBoundary }),
      [4, 7],
    );
    assert.equal(boundaryCalls.length, 0);
  });

  it('returns null without caching when findBoundary fails or page is past text end', () => {
    const pageCharRanges: Array<[number, number] | null> = [null, null];
    assert.equal(
      computePageCharRange({
        page: 2,
        pageCount: 2,
        totalVisibleChars: 5,
        pageWidth: 100,
        pageCharRanges,
        findBoundary: () => -1,
      }),
      null,
    );
    assert.equal(pageCharRanges[1], null);

    // Neighbor ended at the very last char, leaving no text for page 2.
    pageCharRanges[0] = [0, 4];
    assert.equal(
      computePageCharRange({
        page: 2,
        pageCount: 2,
        totalVisibleChars: 5,
        pageWidth: 100,
        pageCharRanges,
        findBoundary: () => {
          throw new Error('Should not be called');
        },
      }),
      null,
    );
    assert.equal(pageCharRanges[1], null);
  });
});
