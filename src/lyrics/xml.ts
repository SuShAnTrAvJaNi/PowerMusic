// Minimal XML reader for TTML. It handles elements, attributes, text, entities, comments, and
// processing instructions. It has no DTD or namespace resolution, because TTML lyric files do not
// need them. Prefixes are kept on names and stripped with localName() by the caller.

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: Array<XmlElement | string>;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body.startsWith('#x')) return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    if (body.startsWith('#')) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    return ENTITIES[body] ?? match;
  });
}

export function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

const TAG_PATTERN = /<(\/?)([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
const ATTR_PATTERN = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  ATTR_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR_PATTERN.exec(source)) !== null) {
    attrs[match[1] ?? ''] = decodeEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

export function parseXml(source: string): XmlElement {
  const root: XmlElement = { name: '#document', attrs: {}, children: [] };
  const stack: XmlElement[] = [root];
  let position = 0;

  while (position < source.length) {
    const next = source.indexOf('<', position);
    const textEnd = next === -1 ? source.length : next;
    if (textEnd > position) {
      const text = source.slice(position, textEnd);
      const top = stack[stack.length - 1];
      if (top && text.trim() !== '') top.children.push(decodeEntities(text));
      else if (top && top !== root) top.children.push(decodeEntities(text));
    }
    if (next === -1) break;
    position = next;

    if (source.startsWith('<!--', position)) {
      const end = source.indexOf('-->', position + 4);
      if (end === -1) throw new Error('Malformed XML: unterminated comment');
      position = end + 3;
      continue;
    }
    if (source.startsWith('<?', position)) {
      const end = source.indexOf('?>', position + 2);
      if (end === -1) throw new Error('Malformed XML: unterminated processing instruction');
      position = end + 2;
      continue;
    }
    if (source.startsWith('<!', position)) {
      const end = source.indexOf('>', position + 2);
      if (end === -1) throw new Error('Malformed XML: unterminated declaration');
      position = end + 1;
      continue;
    }

    TAG_PATTERN.lastIndex = position;
    const match = TAG_PATTERN.exec(source);
    if (!match) throw new Error(`Malformed XML at offset ${position}`);
    position = TAG_PATTERN.lastIndex;

    const [, closing, name = '', attributeSource = '', selfClosing] = match;
    if (closing === '/') {
      const top = stack[stack.length - 1];
      if (!top || top.name !== name) {
        throw new Error(`Malformed XML: unexpected closing tag </${name}>`);
      }
      stack.pop();
      continue;
    }

    const element: XmlElement = { name, attrs: parseAttributes(attributeSource), children: [] };
    const parent = stack[stack.length - 1];
    parent?.children.push(element);
    if (selfClosing !== '/') stack.push(element);
  }

  if (stack.length !== 1) throw new Error(`Malformed XML: unclosed <${stack[stack.length - 1]?.name}>`);
  const top = root.children.find((child): child is XmlElement => typeof child !== 'string');
  if (!top) throw new Error('Malformed XML: no root element');
  return top;
}

export function textOf(node: XmlElement | string): string {
  if (typeof node === 'string') return node;
  return node.children.map(textOf).join('');
}

export function elementChildren(node: XmlElement): XmlElement[] {
  return node.children.filter((child): child is XmlElement => typeof child !== 'string');
}

// Depth-first search for every element whose local name matches.
export function findAll(node: XmlElement, local: string, out: XmlElement[] = []): XmlElement[] {
  for (const child of elementChildren(node)) {
    if (localName(child.name) === local) out.push(child);
    findAll(child, local, out);
  }
  return out;
}

export function attrLocal(node: XmlElement, local: string): string | undefined {
  for (const [key, value] of Object.entries(node.attrs)) {
    if (localName(key) === local) return value;
  }
  return undefined;
}
