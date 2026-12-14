// Only trusted source files reach this runner. SQLCMD commands and GO repeats are unsupported.
export function batches(source) {
  const result = [];
  let lines = [];
  let quote = null;
  let commentDepth = 0;
  for (const line of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!quote && !commentDepth && /^\s*GO(?:\s*--.*)?\s*$/i.test(line)) {
      if (lines.join('\n').trim()) result.push(lines.join('\n'));
      lines = [];
      continue;
    }
    if (!quote && !commentDepth && /^\s*(?::|!!|GO\s+\d)/i.test(line)) {
      throw new Error('Unsupported sqlcmd directive or GO repeat.');
    }
    lines.push(line);
    for (let i = 0; i < line.length; i++) {
      const pair = line.slice(i, i + 2);
      const char = line[i];
      if (quote) {
        if (char === quote) {
          if (line[i + 1] === quote) i++;
          else quote = null;
        }
      } else if (pair === '/*') {
        commentDepth++;
        i++;
      } else if (commentDepth > 0) {
        if (pair === '*/') {
          commentDepth--;
          i++;
        }
      } else if (pair === '--') break;
      else if (char === "'" || char === '"' || char === '[') quote = char === '[' ? ']' : char;
    }
  }
  if (quote || commentDepth) throw new Error('Unclosed SQL literal, identifier or comment.');
  if (lines.join('\n').trim()) result.push(lines.join('\n'));
  return result;
}
