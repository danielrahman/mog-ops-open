// Pure helpers of the chat shell; no app types, no network.

export interface Turn<B> { key: string; bubbles: B[] }

/** One row of the thread per question with everything that came after it. `opens` gives the key of a
 * message that starts a turn, or "" for one that belongs to the turn before it. The key must be the
 * same for a message just sent and its stored version, so the row is not made a second time. */
export function turnsOf<B>(bubbles: B[], opens: (b: B) => string, idOf: (b: B) => string): Turn<B>[] {
  const turns: Turn<B>[] = [];
  for (const b of bubbles) {
    const key = opens(b);
    if (key || !turns.length) turns.push({ key: key || idOf(b), bubbles: [b] });
    else turns[turns.length - 1].bubbles.push(b);
  }
  return turns;
}

/** Markdown still being written, without the marks whose other half has not come yet: they would
 * show as text and then vanish. Finished text goes to the reader as it is. */
export function settled(text: string): string {
  const fences = text.match(/^ {0,3}```/gm)?.length ?? 0;
  if (fences % 2) return /\n? {0,3}`{3,}[^\n]*$/.test(text) ? text.replace(/\n? {0,3}`{3,}[^\n]*$/, '') : `${text.replace(/\n`{1,2}$/, '')}\n\`\`\``;
  const lines = text.split('\n');
  let line = lines.pop() ?? '';
  // A row of a table shows once it is whole, and the header once the line under it is.
  if (/^\s*\|/.test(line)) line = '';
  if (line === '') {
    const rows = lines.length - 1 - lines.findLastIndex(l => !/^\s*\|/.test(l));
    if (rows === 1) lines.pop();
  }
  const done = lines.length ? `${lines.join('\n')}\n` : '';
  line = line.replace(/^\s*(?:[-*+]|\d{1,3}[.)]|#{1,6}|>)?\s*$/, '');
  line = line.replace(/!?\[[^\]]*\]?(?:\([^)]*)?$/, m => (/^!?\[[^\]]*\]\([^)]*$/.test(m) ? m.replace(/^!?\[([^\]]*)\].*$/, '$1') : m.replace(/^!?\[/, '')));
  for (const mark of ['**', '__', '~~', '`']) {
    const at = line.lastIndexOf(mark);
    if (at < 0 || (line.split(mark).length - 1) % 2 === 0) continue;
    line = at + mark.length === line.length ? line.slice(0, at) : line + mark;
  }
  return done + line.replace(/(^|[^*])\*$/, '$1');
}
