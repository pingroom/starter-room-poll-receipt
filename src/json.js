export const JSON_LIMITS = Object.freeze({ depth: 24, nodes: 16384, bytes: 1048576 });
const own = (value, key) => Object.hasOwn(value, key);
export class JsonLimitError extends Error { constructor() { super('JSON exceeds the documented depth, node or byte limits.'); } }

export function assertJson(value, limits = JSON_LIMITS) {
  let nodes = 0; const ancestors = new Set();
  const visit = (item, depth) => {
    if (depth > limits.depth || ++nodes > limits.nodes) throw new JsonLimitError();
    if (item === null || typeof item === 'boolean') return;
    if (typeof item === 'string') { if (!item.isWellFormed()) throw new Error('JSON strings must contain paired Unicode surrogates.'); return; }
    if (typeof item === 'number') { if (!Number.isFinite(item) || Object.is(item, -0)) throw new Error('JSON numbers must be finite, excluding negative zero.'); return; }
    if (typeof item !== 'object' || ancestors.has(item)) throw new Error('Expected a finite JSON tree.');
    const array = Array.isArray(item), prototype = Object.getPrototypeOf(item);
    if (!array && prototype !== null && prototype !== Object.prototype) throw new Error('Expected a plain JSON object.');
    const names = Reflect.ownKeys(item);
    if (array && (names.length !== item.length + 1 || !own(item, 'length'))) throw new Error('JSON arrays must be dense without extra properties.');
    ancestors.add(item);
    for (const key of names) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || !key.isWellFormed()) throw new Error('Invalid JSON member name.');
      if (array && (!/^(?:0|[1-9][0-9]*)$(?![\s\S])/.test(key) || Number(key) >= item.length)) throw new Error('Invalid JSON array property.');
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor.enumerable || !own(descriptor, 'value')) throw new Error('JSON members must be enumerable data properties.');
      visit(descriptor.value, depth + 1);
    }
    ancestors.delete(item);
  };
  visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(value)) > limits.bytes) throw new JsonLimitError();
  return value;
}


function decimalKey(token) {
  const [mantissa, rawExponent = '0'] = token.toLowerCase().split('e');
  const exponent = Number(rawExponent);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 10000) throw new Error('JSON numeric exponent exceeds the supported bound.');
  const negative = mantissa.startsWith('-'), parts = (negative ? mantissa.slice(1) : mantissa).split('.');
  let digits = (parts[0] + (parts[1] ?? '')).replace(/^0+/, ''), power = exponent - (parts[1]?.length ?? 0);
  if (!digits) return '0';
  while (digits.endsWith('0')) { digits = digits.slice(0, -1); power++; }
  return `${negative ? '-' : ''}${digits}e${power}`;
}

// Parse the raw text before Number or JSON.parse can round values or erase duplicate keys.
export function parseStrictJson(text) {
  if (typeof text !== 'string' || !text.isWellFormed()) throw new Error('Expected well-formed JSON text.');
  if (Buffer.byteLength(text) > JSON_LIMITS.bytes) throw new JsonLimitError();
  let at = 0, nodes = 0;
  const fail = () => { throw new Error(`Invalid bounded JSON at UTF-16 offset ${at}. Use unique keys and finite round-trip numeric tokens; negative zero is unsupported.`); };
  const whitespace = () => { while (at < text.length && ' \t\r\n'.includes(text[at])) at++; };
  const string = () => {
    const start = at++; let closed = false;
    while (at < text.length) {
      const code = text.charCodeAt(at), character = text[at++];
      if (character === '"') { closed = true; break; }
      if (code < 32) fail();
      if (character === '\\') {
        const escape = text[at++];
        if (escape === 'u') { if (!/^[0-9a-fA-F]{4}$(?![\s\S])/.test(text.slice(at, at + 4))) fail(); at += 4; }
        else if (!['"', '\\', '/', 'b', 'f', 'n', 'r', 't'].includes(escape)) fail();
      }
    }
    if (!closed) fail();
    const value = JSON.parse(text.slice(start, at));
    if (!value.isWellFormed()) fail();
    return value;
  };
  const parse = depth => {
    whitespace(); if (++nodes > JSON_LIMITS.nodes || depth > JSON_LIMITS.depth) throw new JsonLimitError();
    if (text[at] === '"') return string();
    if (text[at] === '{' || text[at] === '[') {
      const array = text[at++] === '[', result = array ? [] : Object.create(null), end = array ? ']' : '}';
      whitespace(); if (text[at] === end) { at++; return result; }
      while (true) {
        whitespace(); let key;
        if (!array) { if (text[at] !== '"') fail(); key = string(); if (own(result, key)) fail(); whitespace(); if (text[at++] !== ':') fail(); }
        const value = parse(depth + 1);
        if (array) result.push(value); else Object.defineProperty(result, key, { value, writable: true, enumerable: true, configurable: true });
        whitespace(); const separator = text[at++];
        if (separator === end) return result;
        if (separator !== ',') fail();
      }
    }
    for (const [literal, value] of [['true', true], ['false', false], ['null', null]]) if (text.startsWith(literal, at)) { at += literal.length; return value; }
    const token = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(at))?.[0];
    if (!token || token.length > 128) fail();
    at += token.length;
    if (at < text.length && !' \t\r\n,]}'.includes(text[at])) fail();
    const number = Number(token);
    if (!Number.isFinite(number) || Object.is(number, -0) || decimalKey(token) !== decimalKey(String(number))) fail();
    return number;
  };
  const value = parse(0); whitespace(); if (at !== text.length) fail();
  return assertJson(value);
}

export function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.keys(value).map(key => [key, cloneJson(value[key])]));
  return value;
}
