import dictionary from "dictionary-en";
import nspell from "nspell";
import { setImmediate } from "node:timers/promises";

const english = nspell(dictionary);

// Limit the fallback to one edit. Exhaustive multi-edit searches for
// unfamiliar part numbers can block the event loop.
function* edits(word) {
  for (let i = 0; i < word.length - 1; i++) {
    yield word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2);
  }
  for (let i = 0; i <= word.length; i++) {
    const left = word.slice(0, i);
    const right = word.slice(i);
    if (right) yield left + right.slice(1);
    for (const letter of "abcdefghijklmnopqrstuvwxyz") {
      if (right) yield left + letter + right.slice(1);
      yield left + letter + right;
    }
  }
}

export async function localSpelling({ text, signal }) {
  const issues = [];
  const checked = new Map();
  for (const match of text.matchAll(/[\p{L}\p{N}_'-]+/gu)) {
    const problem = match[0];
    if (!/^[A-Z]?[a-z]{3,16}$/.test(problem) || english.correct(problem)) continue;
    if (!checked.has(problem)) {
      if (checked.size >= 32) break;
      await setImmediate(undefined, { signal });
      const suggestions = new Set();
      for (const candidate of edits(problem.toLowerCase())) {
        const value = /^[A-Z]/.test(problem) ? candidate[0].toUpperCase() + candidate.slice(1) : candidate;
        if (english.correct(value)) suggestions.add(value);
        if (suggestions.size === 5) break;
      }
      checked.set(problem, [...suggestions]);
    }
    const suggestions = checked.get(problem);
    if (suggestions.length) issues.push({
      kind: "spelling", problem, start: match.index, end: match.index + problem.length,
      suggestions, message: "Possible spelling mistake (local dictionary).",
    });
  }
  return issues;
}
