/** Stable message IDs keep source wording readable without using it as a wire value. */
export function messageKey(text: string) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return 'm' + (hash >>> 0).toString(36);
}
