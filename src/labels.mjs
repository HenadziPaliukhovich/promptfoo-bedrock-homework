// The two label sets and the rule for a valid answer. No dependencies.
export const CATEGORIES = ['BUG', 'BILLING', 'FEATURE', 'QUESTION'];
export const PRIORITIES = ['CRITICAL', 'HIGH', 'LOW'];

// Business rule (homework_requirements.md): these are never above LOW.
export const ALWAYS_LOW = ['FEATURE', 'QUESTION'];

// Same rule as the is-json assertion in promptfooconfig.holdout.yaml: the whole
// output is JSON with exactly these two keys and allowed values. Throws otherwise.
export function parseLabels(output) {
  let labels = output;
  if (typeof output === 'string') {
    try {
      labels = JSON.parse(output);
    } catch {
      throw new Error(`the answer is not JSON: ${output}`);
    }
  }
  const valid =
    labels !== null &&
    typeof labels === 'object' &&
    Object.keys(labels).sort().join() === 'category,priority' &&
    CATEGORIES.includes(labels.category) &&
    PRIORITIES.includes(labels.priority);
  if (!valid) throw new Error(`the answer does not match the schema: ${JSON.stringify(labels)}`);
  return { category: labels.category, priority: labels.priority };
}
