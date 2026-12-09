import { AuthError } from '../../auth/errors.js';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function requireCurrentChoiceAuthorization(result) {
 if (!result?.pending || !Array.isArray(result.choices) || !result.choices.length) return;
 const metadata=result.authorizationMetadata;
 if (!metadata || !Array.isArray(metadata.lookupLocationIds) || !metadata.lookupLocationIds.length || metadata.lookupLocationIds.length>100 || metadata.lookupLocationIds.some(id=>!uuid.test(id)) || new Set(metadata.lookupLocationIds).size!==metadata.lookupLocationIds.length || !Array.isArray(metadata.lookupModules) || metadata.lookupModules.some(key=>key!=='workorders')) {
  throw new AuthError(409,'ASK_CHOICE_EXPIRED','An earlier choice has expired. Start a new conversation and ask again.');
 }
}
