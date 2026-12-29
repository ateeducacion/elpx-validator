// Checked by `bun run typecheck` with the types of the DOM loaded, which the other files do without:
// there the document that parseContentXml gives is a Document.
import validator from 'elpx-validator';

const parsed = validator.parseContentXml('<ode/>');
export const rootTag: string = parsed.status === 'success' ? parsed.document.documentElement.tagName : '';
