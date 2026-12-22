// Snapshot-only presentation. Never query, re-plan, or change source permissions.
import { analyticsAnswer } from './ask-inline-analytics.js';
import { recordAnswer } from './ask-inline-records.js';

export function inlineAnswer(result, question) {
  if (!result?.report) return null;
  if (result.type === 'record_lookup') return recordAnswer(result, question);
  if (result.type === 'report') return analyticsAnswer(result, question);
  return null;
}
