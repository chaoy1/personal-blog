import { parse, preprocess, postprocess } from 'micromark';
import { frontmatter } from 'micromark-extension-frontmatter';
import { gfm } from 'micromark-extension-gfm';
import { DecodingMode, HtmlEntityDecoder } from 'entities/decode';

// URL parsing trims only C0 controls and ASCII space. Keep the decoded
// span intact for source offsets, including any tabs or line breaks.
export function imageSource(value) {
  let start = 0,
    end = value.length;
  while (start < end && value.charCodeAt(start) <= 32) start++;
  while (end > start && value.charCodeAt(end - 1) <= 32) end--;
  return { start, url: value.slice(start, end) };
}

// Use a separate copy for classification: browser URL parsing removes
// embedded ASCII tabs and line breaks even between two leading slashes.
export function imageAddress(value) {
  const address = imageSource(value).url.replace(/[\t\r\n]/g, '');
  return address.startsWith('//') ? 'https:' + address : address;
}

// parse5 reports decoded URLs, but edits must use offsets in the original attribute.
function advanceAttribute(raw, cursor, url) {
  let decoded = '';
  const decoder = new HtmlEntityDecoder((code) => (decoded += String.fromCodePoint(code)));
  for (let i = 0; i < url.length;) {
    if (raw[cursor] === '\r' && url[i] === '\n') {
      cursor += raw[cursor + 1] === '\n' ? 2 : 1;
      i++;
      continue;
    }
    if (raw[cursor] === '&') {
      decoded = '';
      decoder.startEntity(DecodingMode.Attribute);
      const length = decoder.write(raw, cursor + 1);
      const consumed = length < 0 ? decoder.end() : length;
      if (consumed && decoded && url.startsWith(decoded, i)) {
        cursor += consumed;
        i += decoded.length;
        continue;
      }
    }
    if (raw[cursor] !== url[i]) throw new Error('无法可靠定位图片候选地址');
    cursor++;
    i++;
  }
  return cursor;
}

export function* attributeOffsets(raw, value, candidates) {
  // Match each candidate exactly once, in parser order. URL parameters may
  // themselves contain another candidate's entire address.
  const prefix = /^[^\s=]+\s*=\s*["']?/.exec(raw)?.[0];
  if (!prefix) throw new Error('无法定位图片属性');
  // Parse separators in the decoded value. Map each span back to the
  // original attribute, where commas and whitespace can be entities.
  let cursor = prefix.length,
    offset = 0;
  for (const candidate of candidates) {
    const { url, start: at } = candidate;
    const start = advanceAttribute(raw, cursor, value.slice(offset, at));
    cursor = advanceAttribute(raw, start, url);
    offset = at + url.length;
    yield { start, end: cursor, url, candidate };
  }
}

// Parse with the original container context. A quoted destination can
// have a continuation prefix that is not part of the URL.
export function destinationOffsets(source) {
  const events = postprocess(
    parse({ extensions: [frontmatter(), gfm()] })
      .document()
      .write(preprocess()(source, undefined, true)),
  );
  const offsets = new Map();
  const stack = [];
  for (const [kind, token] of events) {
    if (token.type === 'image' || token.type === 'definition' || token.type === 'link') {
      if (kind === 'enter') stack.push(token.start.offset);
      else stack.pop();
    } else if (
      kind === 'enter' &&
      ['resourceDestinationString', 'definitionDestinationString'].includes(token.type)
    ) {
      offsets.set(stack.at(-1), { start: token.start.offset, end: token.end.offset });
    } else if (kind === 'enter' && token.type === 'label') {
      // For a shared reference, keep the complete original image label.
      offsets.set(token.start.offset, { labelEnd: token.end.offset });
    }
  }
  return offsets;
}

// remark removes container prefixes from HTML. Each parsed line is
// the suffix of its original line, including any CRLF terminator.
export function htmlOffsets(raw, value, base) {
  if (raw === value) return (offset) => base + offset;
  const lines = raw.split(/(?<=\n)|(?<=\r)(?!\n)/);
  let start = 0,
    end = 0;
  const spans = value.split(/(?<=\n)|(?<=\r)(?!\n)/).map((line, i) => {
    if (!lines[i]?.endsWith(line)) throw new Error('无法可靠定位图片属性');
    end += lines[i].length;
    start += line.length;
    return { until: start, delta: end - start };
  });
  let index = 0;
  return (offset) => {
    while (spans[index].until <= offset) index++;
    return base + offset + spans[index].delta;
  };
}

// Keep the source spelling of everything outside a changed destination.
// Offsets refer to the small, LF-normalized input seen by remark.
export function mediaEdits(compact) {
  const edits = [];
  const bom = Number(compact.source.startsWith('\uFEFF'));
  let destinations;
  function destination(node, url, title) {
    destinations ??= destinationOffsets(compact.source);
    const span = destinations.get(node.position.start.offset);
    const escape = (value) => value.replace(/[\\&<>()"|\r\n]/g, (c) => '&#' + c.charCodeAt(0) + ';');
    if (node.type === 'imageReference' && span?.labelEnd !== undefined) {
      const suffix = title == null ? '' : ' "' + escape(title) + '"';
      edits.push({
        start: bom + span.labelEnd,
        end: bom + node.position.end.offset,
        value: '(' + escape(url) + suffix + ')',
      });
    } else if (span?.start !== undefined) {
      edits.push({ start: bom + span.start, end: bom + span.end, value: escape(url) });
    } else throw new Error('无法可靠定位图片地址');
  }
  function attributes(node, changes) {
    if (!changes.length) return;
    const start = bom + node.position.start.offset;
    const raw = compact.source.slice(start, bom + node.position.end.offset);
    const offset = htmlOffsets(raw, node.value, start);
    for (const { attr, candidates } of changes.reverse()) {
      const rawAttr = node.value.slice(attr.startOffset, attr.endOffset);
      for (const { start, end, candidate } of attributeOffsets(rawAttr, attr.value, candidates)) {
        // Preserve all delimiters, container prefixes, unrelated entities
        // and physical line breaks. Even one missing newline can turn an
        // inline HTML tag into a block that consumes the next heading.
        const value = candidate.replacement.replace(/[&"'<>|\x60=\s]/g, (c) => '&#' + c.charCodeAt(0) + ';');
        let from = start;
        for (let i = start; i <= end; i++) {
          if (i !== end && rawAttr[i] !== '\n') continue;
          if (from < i)
            edits.push({
              start: offset(attr.startOffset + from),
              end: offset(attr.startOffset + i - 1) + 1,
              value: from === start ? value : i === end ? '' : '&#9;',
            });
          from = i + 1;
        }
      }
    }
  }
  function apply(original) {
    if (!edits.length) return original;
    let blockIndex = 0,
      markerEnd = 0,
      shift = 0;
    let pair = original.indexOf('\r\n');
    // Edits are sorted, so each code/table marker and CRLF is visited once.
    function originalOffset(position) {
      while (blockIndex < compact.blocks.length) {
        const block = compact.blocks[blockIndex];
        const start = compact.source.indexOf(block.marker, markerEnd);
        if (start < 0) throw new Error('无法可靠定位代码块或表格');
        if (start >= position) break;
        markerEnd = start + block.marker.length;
        shift += block.raw.length - block.indent - block.marker.length;
        blockIndex++;
      }
      while (pair !== -1 && pair < position + shift) {
        shift++;
        pair = original.indexOf('\r\n', pair + 2);
      }
      return position + shift;
    }
    const parts = [];
    let cursor = 0;
    for (const edit of edits.sort((a, b) => a.start - b.start)) {
      const start = originalOffset(edit.start);
      if (start < cursor) throw new Error('无法可靠定位图片地址');
      parts.push(original.slice(cursor, start), edit.value);
      cursor = originalOffset(edit.end);
    }
    parts.push(original.slice(cursor));
    return parts.join('');
  }
  return { destination, attributes, apply };
}
