import { expect, test } from 'bun:test';
import { settled, turnsOf } from './chat/turns.ts';

const group = (list: string[]) => turnsOf(list, b => (b.startsWith('q') ? b : ''), b => b).map(t => [t.key, ...t.bubbles]);

test('a question opens a turn and everything after it belongs there', () => {
  expect(group(['q1', 'a1', 'r1', 'q2', 'q3', 'a3'])).toEqual([['q1', 'q1', 'a1', 'r1'], ['q2', 'q2'], ['q3', 'q3', 'a3']]);
});

test('what stands before the first question is a turn of its own', () => {
  expect(group(['r0', 'a0', 'q1'])).toEqual([['r0', 'r0', 'a0'], ['q1', 'q1']]);
  expect(group([])).toEqual([]);
});

test('unfinished Markdown shows no marks that would vanish later', () => {
  expect(settled('Dnes **víc bí')).toBe('Dnes **víc bí**');
  expect(settled('Dnes **')).toBe('Dnes ');
  expect(settled('Dnes *')).toBe('Dnes ');
  expect(settled('Kód `npm')).toBe('Kód `npm`');
  expect(settled('Seznam:\n- ')).toBe('Seznam:\n');
  expect(settled('Seznam:\n- rýže\n- ku')).toBe('Seznam:\n- rýže\n- ku');
  expect(settled('Viz [menu](https://exam')).toBe('Viz menu');
  expect(settled('Viz [men')).toBe('Viz men');
  expect(settled('Kód:\n```js\nlet a')).toBe('Kód:\n```js\nlet a\n```');
});

test('a table waits for the line under its header', () => {
  expect(settled('Text\n\n| Jídlo | kcal |\n')).toBe('Text\n\n');
  expect(settled('Text\n\n| Jídlo | kcal |\n|---|')).toBe('Text\n\n');
  expect(settled('| Jídlo | kcal |\n|---|---|\n| Rýže | 3')).toBe('| Jídlo | kcal |\n|---|---|\n');
});

test('finished text is left as it is', () => {
  for (const text of ['Zapsáno.', 'Dnes **víc** bílkovin.', '- rýže\n- kuře\n', '70*10 a 2 * 3', '| a | b |\n|---|---|\n| 1 | 2 |\n\nHotovo']) expect(settled(text)).toBe(text);
});
