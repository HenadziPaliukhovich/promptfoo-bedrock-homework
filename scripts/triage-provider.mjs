// The service's classifier as a promptfoo provider, so that the evaluation
// measures exactly what the service does. Settings: src/config.mjs.
import { createClassifier } from '../src/classifier.mjs';
import { modelConfig } from '../src/config.mjs';
import { messageOf } from './lib.mjs';

export default class TriageProvider {
  #classifier = createClassifier(modelConfig());

  id() {
    return `triage:${this.#classifier.model}`;
  }

  async callApi(prompt, context) {
    try {
      const { category, priority, confidence, review } = await this.#classifier.classify(messageOf(context.vars));
      return { output: JSON.stringify({ category, priority }), metadata: { confidence, review } };
    } catch (error) {
      return { error: error.message };
    }
  }
}
