/**
 * Line-based diff helpers.
 *
 * Implements a Myers diff over arrays of lines. The result is a flat list of
 * operations, each either equal, added, or removed, with line numbers for both
 * sides. Whitespace and indentation are preserved verbatim.
 */

export type DiffOp = 'equal' | 'added' | 'removed';

export interface DiffLine {
  op: DiffOp;
  /** 1-based line number in the old text, or null when the line was added. */
  oldLineNo: number | null;
  /** 1-based line number in the new text, or null when the line was removed. */
  newLineNo: number | null;
  /** The line content without a trailing newline. */
  content: string;
}

/**
 * Split text into lines without dropping a trailing empty line produced by a
 * final newline. A trailing "\n" does not create an extra empty entry; an
 * embedded blank line does.
 */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  // Normalise CRLF to LF for comparison while keeping content. We keep the
  // original line content (without the line ending) so indentation/whitespace
  // inside the line is preserved.
  const normalised = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalised.split('\n');
  // Drop a single trailing empty element caused by a final newline.
  if (lines.length > 0 && lines[lines.length - 1] === '' && text.endsWith('\n')) {
    lines.pop();
  }
  return lines;
}

/**
 * Compute a line-based diff between two texts.
 *
 * Returns an array of DiffLine entries. For large inputs (more than
 * maxLines lines on either side) the function returns null so callers can
 * show a graceful fallback instead of freezing the UI.
 */
export function diffLines(oldText: string, newText: string, maxLines = 5000): DiffLine[] | null {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  if (a.length > maxLines || b.length > maxLines) return null;

  const n = a.length;
  const m = b.length;

  // Trivial cases.
  if (n === 0 && m === 0) return [];
  if (n === 0) {
    return b.map((line, i) => ({ op: 'added', oldLineNo: null, newLineNo: i + 1, content: line }));
  }
  if (m === 0) {
    return a.map((line, i) => ({ op: 'removed', oldLineNo: i + 1, newLineNo: null, content: line }));
  }

  // Myers diff.
  const max = n + m;
  const offset = max;
  const v = new Array<number>(2 * max + 1).fill(0);
  // trace[d] holds a copy of v after processing d.
  const trace: number[][] = [];

  let foundD = -1;
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[k - 1 + offset] < v[k + 1 + offset])) {
        x = v[k + 1 + offset];
      } else {
        x = v[k - 1 + offset] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[k + offset] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break outer;
      }
    }
  }

  if (foundD < 0) {
    // Should not happen; fall back to treating everything as removed+added.
    const out: DiffLine[] = [];
    a.forEach((line, i) => out.push({ op: 'removed', oldLineNo: i + 1, newLineNo: null, content: line }));
    b.forEach((line, i) => out.push({ op: 'added', oldLineNo: null, newLineNo: i + 1, content: line }));
    return out;
  }

  // Backtrack to build the edit script (in reverse).
  const edits: Array<{ op: DiffOp; x: number; y: number }> = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d--) {
    const prevV = trace[d];
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && prevV[k - 1 + offset] < prevV[k + 1 + offset])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevV[prevK + offset];
    const prevY = prevX - prevK;
    // Diagonal (equal) steps.
    while (x > prevX && y > prevY) {
      x--;
      y--;
      edits.push({ op: 'equal', x, y });
    }
    if (d > 0) {
      // The non-diagonal step.
      if (x === prevX) {
        // insertion in b (added)
        y--;
        edits.push({ op: 'added', x, y });
      } else {
        x--;
        edits.push({ op: 'removed', x, y });
      }
    }
  }
  // Remaining diagonal at d=0.
  while (x > 0 && y > 0 && a[x - 1] === b[y - 1]) {
    x--;
    y--;
    edits.push({ op: 'equal', x, y });
  }

  edits.reverse();

  // Convert to DiffLine with 1-based line numbers.
  const result: DiffLine[] = [];
  for (const e of edits) {
    if (e.op === 'equal') {
      result.push({ op: 'equal', oldLineNo: e.x + 1, newLineNo: e.y + 1, content: a[e.x] });
    } else if (e.op === 'added') {
      result.push({ op: 'added', oldLineNo: null, newLineNo: e.y + 1, content: b[e.y] });
    } else {
      result.push({ op: 'removed', oldLineNo: e.x + 1, newLineNo: null, content: a[e.x] });
    }
  }
  return result;
}

/** Count added/removed lines in a diff result. */
export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.op === 'added') added++;
    else if (l.op === 'removed') removed++;
  }
  return { added, removed };
}
