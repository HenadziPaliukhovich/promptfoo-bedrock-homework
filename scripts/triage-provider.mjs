// The service's classifier as a promptfoo provider, so that the evaluation
// measures exactly what the service does. Settings: src/config.mjs.
import { createClassifier } from '../src/classifier.mjs';
import { modelConfig } from '../src/config.mjs';

export default class TriageProvider {
  #classifier = createClassifier(modelConfig());

  id() {
    return `triage:${this.#classifier.model}`;
  }

  async callApi(prompt, context) {
    try {
      const { category, priority, confidence, review } = await this.#classifier.classify(context.vars.user_message);
      return { output: JSON.stringify({ category, priority }), metadata: { confidence, review } };
    } catch (error) {
      return { error: error.message };
    }
  }
}
