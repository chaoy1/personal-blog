import { hasVisibleText, validDay, validVersion } from './validation.mjs';

function nullableText(value) {
  return value === null || typeof value === 'string';
}

export function validSections(sections) {
  return (
    sections === null ||
    (Array.isArray(sections) &&
      sections.every(
        (section) =>
          typeof section?.heading === 'string' &&
          Array.isArray(section.blocks) &&
          section.blocks.every(
            (block) =>
              typeof block === 'string' ||
              (typeof block?.src === 'string' &&
                !!block.src.trim() &&
                (block.alt == null || typeof block.alt === 'string') &&
                (block.caption == null || typeof block.caption === 'string')),
          ),
      ))
  );
}

// Historical imports sometimes left an empty section in place of rendered text.
// Call after validSections so a malformed block cannot hide a real image.
export function hasSectionContent(sections) {
  return !!sections?.some(
    ({ heading, blocks }) =>
      hasVisibleText(heading) || blocks.some((block) => typeof block !== 'string' || hasVisibleText(block)),
  );
}

// Older snapshots have explicit nulls for rendered fields. A missing key means
// the response cannot be trusted for a download, restore or offline backup.
export function validRevisionSource(row, target, id) {
  const about = target === 'about';
  return (
    row?.id === id &&
    Number.isSafeInteger(id) &&
    id > 0 &&
    row.target === target &&
    (about || /^articles\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(target)) &&
    validVersion(row.updated_at) &&
    typeof row.title === 'string' &&
    !!row.title.trim() &&
    typeof row.markdown === 'string' &&
    nullableText(row.excerpt) &&
    nullableText(row.reading_time) &&
    (about
      ? row.published_on === null && row.sections === null
      : validDay(row.published_on) && validSections(row.sections))
  );
}

export function validRevision(row, target, id) {
  return validRevisionSource(row, target, id) && nullableText(row.html);
}
