import { describe, expect, it } from 'vitest';
import { diffLines, splitLines } from './diff';

describe('splitLines', () => {
  it('handles empty string', () => {
    expect(splitLines('')).toEqual([]);
  });
  it('preserves trailing content without extra blank', () => {
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
  });
  it('preserves internal blank lines', () => {
    expect(splitLines('a\n\nb')).toEqual(['a', '', 'b']);
  });
  it('normalises CRLF', () => {
    expect(splitLines('a\r\nb')).toEqual(['a', 'b']);
  });
});

describe('diffLines', () => {
  it('identical contents produce all equal', () => {
    const r = diffLines('a\nb\nc', 'a\nb\nc');
    expect(r).not.toBeNull();
    expect(r!.every((l) => l.op === 'equal')).toBe(true);
    expect(r).toHaveLength(3);
  });

  it('added lines', () => {
    const r = diffLines('a\nc', 'a\nb\nc');
    expect(r).not.toBeNull();
    const added = r!.filter((l) => l.op === 'added');
    expect(added).toHaveLength(1);
    expect(added[0].content).toBe('b');
  });

  it('removed lines', () => {
    const r = diffLines('a\nb\nc', 'a\nc');
    expect(r).not.toBeNull();
    const removed = r!.filter((l) => l.op === 'removed');
    expect(removed).toHaveLength(1);
    expect(removed[0].content).toBe('b');
  });

  it('modified section', () => {
    const r = diffLines('a\nb\nc', 'a\nB\nc');
    expect(r).not.toBeNull();
    expect(r!.some((l) => l.op === 'removed' && l.content === 'b')).toBe(true);
    expect(r!.some((l) => l.op === 'added' && l.content === 'B')).toBe(true);
  });

  it('empty files', () => {
    expect(diffLines('', '')).toEqual([]);
    const r = diffLines('', 'x');
    expect(r).toHaveLength(1);
    expect(r![0].op).toBe('added');
    const r2 = diffLines('x', '');
    expect(r2).toHaveLength(1);
    expect(r2![0].op).toBe('removed');
  });

  it('whitespace and indentation preserved', () => {
    const r = diffLines('  indented\n\ttabbed', '  indented\n\ttabbed  ');
    expect(r).not.toBeNull();
    const removed = r!.find((l) => l.op === 'removed');
    const added = r!.find((l) => l.op === 'added');
    expect(removed?.content).toBe('\ttabbed');
    expect(added?.content).toBe('\ttabbed  ');
  });

  it('line numbers correct', () => {
    const r = diffLines('a\nb', 'a\nX\nb');
    expect(r).not.toBeNull();
    const added = r!.find((l) => l.op === 'added')!;
    expect(added.newLineNo).toBe(2);
    expect(added.oldLineNo).toBeNull();
  });

  it('large file returns null', () => {
    const big = Array(5001).fill('x').join('\n');
    expect(diffLines(big, 'y')).toBeNull();
  });
});