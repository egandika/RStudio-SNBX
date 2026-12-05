/** Token-aware lowering for the supported Luau syntax subset. Strings and comments are opaque. */
interface Token { text: string; start: number; end: number }
function tokenize(source: string): Token[] {
  const pattern = /--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\s+|[A-Za-z_]\w*|\d+(?:\.\d+)?|\.\.=|[+*\/-]=|::|\.\.|[^\s]/g;
  return [...source.matchAll(pattern)].filter(m => !/^\s|^--/.test(m[0])).map(m => ({ text: m[0], start: m.index!, end: m.index! + m[0].length }));
}
export function preprocessLuau(source: string): string {
  const tokens = tokenize(source);
  const edits: { start: number; end: number; text: string }[] = [];
  const removeType = (at: number): number => {
    let j = at + 1, depth = 0;
    for (; j < tokens.length; j++) {
      const t = tokens[j].text;
      if (depth === 0 && (['=', ',', ')', ';', 'do', 'end'].includes(t) || (j > at + 1 && source.slice(tokens[j - 1].end, tokens[j].start).includes('\n')))) break;
      if (['{', '(', '<', '['].includes(t)) depth++;
      if (['}', ')', '>', ']'].includes(t)) { if (!depth) break; depth--; }
      if (depth === 0 && j > at + 1 && !['|', '&', '?', '.'].includes(t) && !['|', '&', '.'].includes(tokens[j - 1].text) && /^[A-Za-z_]\w*$/.test(t)) break;
    }
    edits.push({ start: tokens[at].start, end: tokens[j - 1]?.end ?? tokens[at].end, text: (source.slice(tokens[at].start, tokens[j - 1]?.end ?? tokens[at].end).match(/\n/g) ?? []).join('') });
    return j - 1;
  };
  const blocks: { kind: string; label?: string; pending?: boolean }[] = [];
  let labelId = 0;
  let localDeclaration = false;
  let functionPending = false;
  let functionParams = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], t = token.text;
    if (t === 'local') localDeclaration = true;
    if (t === '=' || t === ';' || (i > 0 && source.slice(tokens[i - 1].end, token.start).includes('\n'))) {
      if (t !== 'local') localDeclaration = false;
    }
    if (t === 'function') { blocks.push({ kind: 'function' }); functionPending = true; }
    else if (functionPending && t === '(') { functionParams = 1; functionPending = false; }
    else if (functionParams && t === '(') functionParams++;
    else if (functionParams && t === ')') { functionParams--; if (!functionParams && tokens[i + 1]?.text === ':') { i = removeType(i + 1); continue; } }
    if (t === '::') {
      // Only nominal datatype/class assertions are supported by this runtime.
      // Erasure never substitutes a value or changes original source locations.
      const name = tokens[i + 1];
      if (!name || !/^[A-Za-z_]\w*$/.test(name.text))
        throw new SyntaxError('Only named Luau type assertions are supported');
      let end = i + 1;
      while (tokens[end + 1]?.text === '.' && /^[A-Za-z_]\w*$/.test(tokens[end + 2]?.text ?? '')) end += 2;
      if (tokens[end + 1]?.text === '?') end++;
      if (['<', '|', '&', '{', '->', '::'].includes(tokens[end + 1]?.text))
        throw new SyntaxError('Complex Luau type assertions are unsupported');
      edits.push({start: token.start, end: tokens[end].end, text: (source.slice(token.start,tokens[end].end).match(/\n/g) ?? []).join('')});
      i = end;
      continue;
    }
    if (t === ':' && (localDeclaration || functionParams > 0) && tokens[i + 2]?.text !== '(') { i = removeType(i); continue; }
    if (t === 'for' || t === 'while' || t === 'repeat') {
      const label = `__luau_continue_${++labelId}`;
      blocks.push({ kind: t, label, pending: t !== 'repeat' });
    } else if (t === 'if') blocks.push({ kind: 'if' });
    else if (t === 'do') {
      const top = blocks[blocks.length - 1];
      if (top?.pending) { top.pending = false; edits.push({ start: token.end, end: token.end, text: ' do ' }); }
      else blocks.push({ kind: 'do' });
    } else if (t === 'continue') {
      let loop: typeof blocks[number] | undefined;
      for (let j = blocks.length - 1; j >= 0; j--) { if (blocks[j].kind === 'function') break; if (blocks[j].label) { loop = blocks[j]; break; } }
      if (!loop) throw new SyntaxError('continue outside a loop');
      if (loop.kind === 'repeat') throw new SyntaxError('continue in repeat/until is unsupported; use while instead');
      edits.push({ start: token.start, end: token.end, text: `goto ${loop.label}` });
    } else if (t === 'end' || t === 'until') {
      const block = blocks.pop();
      if (block?.label) {
        if (block.kind === 'repeat') continue;
        edits.push({ start: token.start, end: token.start, text: `end ::${block.label}:: ` });
      }
    }
    if (['+=', '-=', '*=', '/=', '..='].includes(t)) {
      let start = i - 1, depth = 0;
      for (; start >= 0; start--) {
        const p = tokens[start].text;
        if (p === ']') depth++;
        else if (p === '[') depth--;
        if (depth === 0 && start > 0 && tokens[start - 1].text !== '.' && tokens[start - 1].text !== ']' && !['.', '['].includes(p)) break;
      }
      const lhs = source.slice(tokens[Math.max(0, start)].start, token.start).trim();
      if (!/^[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*|\[[^\]]+\])*$/.test(lhs)) throw new SyntaxError('Unsupported compound assignment target');
      if (/\[.*\(/.test(lhs)) throw new SyntaxError('Compound indexed targets with calls are unsupported');
      let rhsEnd = i + 1, nesting = 0;
      const operators = ['+', '-', '*', '/', '..', '^', '%', 'and', 'or', '=', '<', '>', '~', ','];
      for (; rhsEnd < tokens.length; rhsEnd++) {
        const r = tokens[rhsEnd].text;
        if (nesting === 0 && ([';', 'end', 'else', 'elseif', 'until'].includes(r) ||
          (rhsEnd > i + 1 && source.slice(tokens[rhsEnd - 1].end, tokens[rhsEnd].start).includes('\n') && !operators.includes(tokens[rhsEnd - 1].text) && !operators.includes(r)))) break;
        if (['(', '[', '{'].includes(r)) nesting++;
        if ([')', ']', '}'].includes(r)) { if (!nesting) break; nesting--; }
      }
      if (rhsEnd === i + 1) throw new SyntaxError('Missing compound assignment expression');
      edits.push({ start: token.start, end: token.end, text: `= ${lhs} ${t.slice(0, -1)} (` });
      const end = tokens[rhsEnd - 1].end;
      edits.push({ start: end, end, text: ')' });
    }
  }
  for (const edit of edits.sort((a, b) => b.start - a.start || b.end - a.end)) source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  return source;
}
export const transpileLuau = preprocessLuau;
