export interface VisibleTextNode {
  length: number;
  textContent: string | null;
}

export interface VisibleTextIndex<T extends VisibleTextNode = Text> {
  visibleTextNodes: T[];
  nodeStartOffsets: number[];
  nodeToIndex: Map<T, number>;
  totalVisibleChars: number;
  allTexts: string;
  allTextsBuilt: boolean;
}

export type PageCharRange = [number, number];

export function createEmptyVisibleTextIndex<T extends VisibleTextNode = Text>(): VisibleTextIndex<T> {
  return {
    visibleTextNodes: [],
    nodeStartOffsets: [],
    nodeToIndex: new Map<T, number>(),
    totalVisibleChars: 0,
    allTexts: '',
    allTextsBuilt: false,
  };
}

/**
 * Builds a compact prefix-sum index over non-empty visible text nodes.
 * `allTexts` is intentionally left unbuilt until search or text slicing needs it.
 */
export function buildVisibleTextIndex<T extends VisibleTextNode>(nodes: T[]): VisibleTextIndex<T> {
  const visibleTextNodes: T[] = [];
  const nodeStartOffsets: number[] = [];
  const nodeToIndex = new Map<T, number>();
  let totalVisibleChars = 0;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const len = node.length;
    if (len <= 0) {
      continue;
    }
    nodeToIndex.set(node, visibleTextNodes.length);
    visibleTextNodes.push(node);
    nodeStartOffsets.push(totalVisibleChars);
    totalVisibleChars += len;
  }

  return {
    visibleTextNodes,
    nodeStartOffsets,
    nodeToIndex,
    totalVisibleChars,
    allTexts: '',
    allTextsBuilt: false,
  };
}

/**
 * Lazily concatenates all indexed visible text nodes once and caches the result.
 */
export function ensureAllTexts<T extends VisibleTextNode>(index: VisibleTextIndex<T>): string {
  if (!index.allTextsBuilt) {
    index.allTexts = index.visibleTextNodes.map((n) => n.textContent || '').join('');
    index.allTextsBuilt = true;
  }
  return index.allTexts;
}

/**
 * Maps a global visible character index to its owning text node and local offset
 * via binary search over `nodeStartOffsets` in O(log(nodes)).
 */
export function charIndexToNodeOffset<T extends VisibleTextNode>(
  index: VisibleTextIndex<T>,
  charIndex: number,
): { node: T; offset: number } {
  if (charIndex < 0 || charIndex >= index.totalVisibleChars) {
    throw new RangeError(
      `charIndex ${charIndex} out of bounds for totalVisibleChars ${index.totalVisibleChars}`,
    );
  }

  const starts = index.nodeStartOffsets;
  let low = 0;
  let high = starts.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (starts[mid] <= charIndex) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  const nodeIndex = high;
  return {
    node: index.visibleTextNodes[nodeIndex],
    offset: charIndex - starts[nodeIndex],
  };
}

/**
 * Maps a text node and local character offset back to its global visible character
 * index in O(1), returning -1 if the node or offset is not indexed.
 */
export function lookupVisibleCharIndex<T extends VisibleTextNode>(
  index: VisibleTextIndex<T>,
  node: T,
  offset: number,
): number {
  const nodeIndex = index.nodeToIndex.get(node);
  if (nodeIndex === undefined) {
    return -1;
  }
  if (offset < 0 || offset >= index.visibleTextNodes[nodeIndex].length) {
    return -1;
  }
  return index.nodeStartOffsets[nodeIndex] + offset;
}

/**
 * Returns the inclusive character range `[startCharIndex, endCharIndex]` using
 * lazily cached `allTexts`.
 */
export function sliceVisibleTexts<T extends VisibleTextNode>(
  index: VisibleTextIndex<T>,
  startCharIndex: number,
  endCharIndex: number,
): string {
  if (
    startCharIndex < 0 ||
    endCharIndex < startCharIndex ||
    startCharIndex >= index.totalVisibleChars
  ) {
    return '';
  }
  const allTexts = ensureAllTexts(index);
  const clampedEnd = Math.min(endCharIndex, index.totalVisibleChars - 1);
  return allTexts.slice(startCharIndex, clampedEnd + 1);
}

/**
 * Computes and caches the inclusive `[startCharIndex, endCharIndex]` range for a
 * 1-based page number, reusing adjacent cached page ranges in O(1) when present.
 */
export function computePageCharRange(params: {
  page: number;
  pageCount: number;
  totalVisibleChars: number;
  pageWidth: number;
  pageCharRanges: Array<PageCharRange | null>;
  findBoundary: (binBoundary: number, leftSearchIndex: number, rightSearchIndex: number) => number;
}): PageCharRange | null {
  const { page, pageCount, totalVisibleChars, pageWidth, pageCharRanges, findBoundary } = params;
  if (totalVisibleChars === 0 || page < 1 || page > pageCount) {
    return null;
  }

  const nZ = page - 1;
  const cached = pageCharRanges[nZ];
  if (cached) {
    return cached;
  }

  let pageStartCharIndex = 0;
  if (page !== 1) {
    const prevRange = pageCharRanges[nZ - 1];
    if (prevRange) {
      pageStartCharIndex = prevRange[1] + 1;
    } else {
      const boundary = findBoundary(pageWidth * nZ, 0, totalVisibleChars - 1);
      if (boundary < 0) {
        return null;
      }
      pageStartCharIndex = boundary + 1;
    }
  }

  if (pageStartCharIndex >= totalVisibleChars) {
    return null;
  }

  let pageEndCharIndex = totalVisibleChars - 1;
  if (page !== pageCount) {
    const nextRange = pageCharRanges[nZ + 1];
    if (nextRange) {
      pageEndCharIndex = nextRange[0] - 1;
    } else {
      const boundary = findBoundary(pageWidth * page, pageStartCharIndex, totalVisibleChars - 1);
      if (boundary < 0) {
        return null;
      }
      pageEndCharIndex = boundary;
    }
  }

  if (pageEndCharIndex < pageStartCharIndex) {
    return null;
  }

  const range: PageCharRange = [pageStartCharIndex, pageEndCharIndex];
  pageCharRanges[nZ] = range;
  return range;
}
