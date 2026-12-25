import { readFileSync } from 'node:fs';

const load = (file) =>
  parseWords(readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8').replace(/^#.*$/gm, ''), Infinity);

/** Split comma/newline separated text into clean, unique words. */
export function parseWords(text, max = 5000) {
  const seen = new Map();
  for (const raw of String(text).split(/[,\n\r]+/)) {
    const word = raw.replace(/\s+/g, ' ').trim();
    const key = normalize(word);
    if (key && word.length <= 32 && !seen.has(key)) seen.set(key, word);
    if (seen.size >= max) break;
  }
  return [...seen.values()];
}

/** Ignore case, accents, spaces and punctuation when comparing guesses. */
export const normalize = (s) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** True when a and b differ by one insert, delete, replace, or neighbour swap. */
export function isClose(a, b) {
  if (a === b || b.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const ra = a.slice(i), rb = b.slice(i);
  return (
    ra.slice(1) === rb.slice(1) ||
    ra.slice(1) === rb ||
    ra === rb.slice(1) ||
    (ra[0] === rb[1] && ra[1] === rb[0] && ra.slice(2) === rb.slice(2))
  );
}

export const CORE = load('core.txt');
export const EXTENDED = load('extended.txt');
