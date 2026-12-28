/**
 * Refused values in plain words. The routes answer with the first
 * thing a schema finds wrong and our pages show that answer as it is,
 * so it names the field as the page labels it and says what is
 * allowed.
 */
import type { z } from 'zod';

/** The fields of a meeting type, as Settings labels them. */
export const MEETING_TYPE_LABELS = {
  name: 'Name',
  slug: 'Link',
  description: 'Description',
  participantLimit: 'People (max)',
  openLeadMinutes: 'Room opens (min before)',
  closeLagMinutes: 'Room closes (min after)',
  extensionMinutes: 'Extension (min)',
  extensionsAllowed: 'Extensions allowed',
};

/** What is allowed, for the refusals a person can run into. */
function allowed(issue: z.core.$ZodRawIssue): string | undefined {
  if (issue.code === 'invalid_type' && issue.expected === 'int') return 'enter a whole number';
  if (issue.code !== 'too_small' && issue.code !== 'too_big') return undefined;
  const small = issue.code === 'too_small';
  const limit = small ? issue.minimum : issue.maximum;
  switch (issue.origin) {
    case 'number':
      return `enter ${limit} or ${small ? 'more' : 'less'}`;
    case 'int': // so many digits that the limit here is not the field's own
      return `enter a ${small ? 'larger' : 'smaller'} number`;
    case 'string':
      return `use at ${small ? 'least' : 'most'} ${limit} character${limit === 1 ? '' : 's'}`;
    default:
      return undefined;
  }
}

/**
 * For a schema's `safeParse`. A message the schema sets itself goes
 * before these, and a field without a label keeps zod's words.
 */
export function plainWords(labels: Record<string, string>) {
  return {
    error: (issue: z.core.$ZodRawIssue) => {
      const label = labels[String(issue.path?.[0])];
      const rule = allowed(issue);
      return label && rule ? `${label}: ${rule}.` : undefined;
    },
  };
}
