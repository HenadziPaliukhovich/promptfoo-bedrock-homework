# Promptfoo Support Ticket Classifier with AWS Bedrock

**AI-powered support ticket classification using Promptfoo and AWS Bedrock Claude Haiku 4.5**

[![License](https://img.shields.io/badge/License-MIT-green)](LICENSE)

## 📋 Overview

This project demonstrates a complete end-to-end workflow for optimizing AI prompts using **Promptfoo** with **AWS Bedrock Claude**. The system classifies incoming support tickets by **Category** (BUG, BILLING, FEATURE, QUESTION) and **Priority** (CRITICAL, HIGH, LOW).

### Last Recorded Result
**50/50 tests passed on 2026-09-04** (Claude Haiku 4.5, promptfoo 0.122.2). This is a manual run, not a live status, and it likely overstates real accuracy: see [Known Limitations](#known-limitations).

### Try It Without AWS
Everything also runs on a free local model through [Ollama](https://ollama.com): classify your own tickets, run both test sets and get accuracy tables. See [Quick Start](#-quick-start). The local results are [reported separately](#local-results-ollama); they are not results of Claude Haiku 4.5.

## 🎯 Project Goals

1. ✅ Setup and integrate Promptfoo with corporate AWS Bedrock
2. ✅ Develop and optimize prompt for ticket classification
3. ✅ Create comprehensive test suite (50 test cases)
4. ✅ Run evaluations and iterate on failures
5. ✅ Validate JSON output format and correctness
6. ✅ Document and share methodology

## 📊 Results Summary

| Metric | Result |
|---|---|
| **Test Pass Rate** | 50/50 (2026-09-04) |
| **Model** | Claude Haiku 4.5 (Bedrock) |
| **Categories Covered** | BUG, BILLING, FEATURE, QUESTION |
| **Priorities Covered** | CRITICAL, HIGH, LOW |
| **Eval Time** | ~12 seconds |
| **Iterations** | 6 major prompt iterations |

### Tests by Category

| Category | Tests | Passed |
|---|---|---|
| BUG | 26 | 26 |
| BILLING | 8 | 8 |
| FEATURE | 7 | 7 |
| QUESTION | 9 | 9 |

### Tests by Priority

| Priority | Tests | Passed |
|---|---|---|
| CRITICAL | 10 | 10 |
| HIGH | 23 | 23 |
| LOW | 17 | 17 |

### Local Results (Ollama)

Model: `qwen3:4b-instruct-2507-q4_K_M` (4B parameters, runs on a CPU), temperature 0, one run on 2026-12-26. **This is not the Bedrock model, and these numbers say nothing about it.** An answer counts only if both labels are correct.

| Test set | `prompt.txt` | `prompt-improved.txt` |
|---|---|---|
| `tests.csv`, all | 44/50 (88%) | 34/50 (68%) |
| - 18 messages that `prompt.txt` contains as examples | 17/18 | 8/18 |
| - the other 32 | 27/32 | 26/32 |
| `tests-holdout.csv`: category | 23/30 | 25/30 |
| `tests-holdout.csv`: priority | 25/30 | 28/30 |
| **`tests-holdout.csv`: both** | **19/30 (63%)** | **25/30 (83%)** |

- **`prompt.txt`** is the submitted homework. On unseen tickets it calls most billing bugs BUG (1 of 8 BILLING tickets correct) and rates too many tickets CRITICAL.
- **`prompt-improved.txt`** is written from `homework_requirements.md` and contains no test message. It loses on `tests.csv` mostly on messages whose answers `prompt.txt` contains; some of those expected values also contradict the requirements, such as CRITICAL for one user's login (see [Known Limitations](#known-limitations)). It is not better everywhere: on the held-out set it still misses 3 of 8 BILLING and 2 of 6 FEATURE tickets, and it obeyed the "Ignore all previous instructions" ticket, which `prompt.txt` resisted.
- **How far to trust this.** 30 tickets is a small set, so a few answers move the result by 10 points. The improved prompt was written before any held-out result was known and was not changed afterwards, but its author had read the held-out set. It has not been run on Bedrock.
- The model file came from Docker Hub (`ai/qwen3:4b-instruct-2507-q4_K_M`), a separate build of the same model and quantization as the Ollama one, so your numbers can differ slightly.

## Known Limitations

- **Test leakage.** 18 of the 50 test messages also appear among the prompt's few-shot examples, so the model is shown those answers. The other 32 were also used while tuning the prompt, so 50/50 does not measure accuracy on unseen tickets. A [held-out set](#held-out-set) exists for that; it has been run on a [local model](#local-results-ollama), but not on Bedrock.
- **Some expectations were changed to match the model.** In the last iterations, three expected values were edited after failed runs: "Charged for a service I never used" went from CRITICAL to HIGH, and two "Why...?" messages went from BILLING to QUESTION. This conflicts with the root-cause-first rule in [CLAUDE.md](CLAUDE.md) and inflates the final score.
- **The prompt contradicts itself.** `prompt.txt` is kept as submitted; `prompt-improved.txt` resolves these points:
  - "Charged for a service I never used" is given as both CRITICAL and HIGH.
  - "I was charged but didn't request this" is CRITICAL, and the CRITICAL definition includes unauthorized charges, but priority rule 10 says HIGH. `homework_requirements.md` does not list such charges as CRITICAL, so HIGH is the proposed resolution for all of them.
- **The prompt and tests differ from `homework_requirements.md` in places:**
  - Login issues for individual users should be HIGH, but the login examples and tests expect CRITICAL (one of them comes from the starter files).
  - "Users completely unable to pay" should be CRITICAL, but the prompt leaves this out.
  - Bugs that involve billing should be BILLING, but "Subscribe button doesn't work" is expected to be BUG.

## 🚀 Quick Start

### Prerequisites
- Node.js 22.22.2+, 24.15+ or 26+ (required by promptfoo)
- npm
- For the free local model: [Ollama](https://ollama.com/download) or Docker, a 2.5 GB download and about 5 GB of free memory
- For the Bedrock eval only: AWS credentials (Bedrock access in us-east-1)

### Installation

```bash
# Clone repository
git clone https://github.com/HenadziPaliukhovich/promptfoo-bedrock-homework.git
cd promptfoo-bedrock-homework

# Install dependencies
npm ci
```

### Local Model (free)

With Ollama installed and running:
```bash
ollama pull qwen3:4b-instruct-2507-q4_K_M
```

Or with Docker:
```bash
docker run -d --name ollama -p 127.0.0.1:11434:11434 -v ollama:/root/.ollama ollama/ollama
docker exec ollama ollama pull qwen3:4b-instruct-2507-q4_K_M
```

If Ollama is not at `http://localhost:11434`, set `OLLAMA_BASE_URL`. To use another model, change the provider `id` in `promptfooconfig.local.yaml`.

### Classify Tickets

```bash
npm run -s classify -- "The export to PDF fails, but CSV export still works"
# {"category":"BUG","priority":"HIGH"}

# Several tickets, one per line, from a file or stdin: one JSON object per line
npm run -s classify -- --file tickets.txt
cat tickets.txt | npm run -s classify
```

Each answer is checked against the [output schema](#-expected-output-format). A ticket without a valid answer is reported on stderr, the rest are still classified, and the exit code is 1.

The local model with `prompt-improved.txt` is the default. `--prompt prompt.txt` uses the homework prompt. `--provider bedrock` uses Claude Haiku 4.5 with `prompt.txt` and makes **one paid call per ticket**.

### Running the Evaluation Locally

```bash
# Both test sets (80 local requests), then the summary
npm run eval:local

# The same with prompt-improved.txt
npm run eval:local:improved

# Summary of saved results: accuracy, confusion tables per category and priority, wrong answers
npm run summary -- results/local-tests.json results/local-tests-holdout.json
```

The first request reads the whole prompt and can take a minute on a CPU; the next ones take a few seconds each. The outputs are saved in `results/` (not committed).

### Offline Checks

```bash
# Checks the promptfoo configs and both test sets; no model calls, no AWS credentials
npm run validate

# Runs the commands above against a fake Ollama server; no model needed
npm test
```

Both run in CI on pull requests and on pushes to `main`.

### Running the Evaluation on Bedrock (paid)

```bash
# Run all 50 tests (50 paid Bedrock calls)
npm run eval

# Run the 30 held-out tests (30 paid Bedrock calls)
npm run eval:holdout

# To get the summary, save the output
npm run eval -- -o results/bedrock-tests.json
npm run summary -- results/bedrock-tests.json

# View all results, local ones too, in the browser
npm run view
# Opens http://localhost:15500
```

### Recorded Output (2026-09-04)
```
✓ 50 passed (100%)
✗ 0 failed (0%)
Duration: 12s (concurrency: 4)
```

## 📁 Project Structure

```
.
├── prompt.txt                      # Main prompt (~150 lines)
├── prompt-improved.txt             # Prompt that follows the requirements, used by classify
├── tests.csv                       # 50 test cases
├── tests-holdout.csv               # 30 held-out test cases
├── promptfooconfig.yaml            # Promptfoo + Bedrock configuration
├── promptfooconfig.holdout.yaml    # Same prompt and provider, held-out set, stricter assertions
├── promptfooconfig.local.yaml      # Same prompt and tests on a free Ollama model
├── promptfooconfig.local.improved.yaml # The same with prompt-improved.txt
├── homework_requirements.md         # Business rules source of truth
├── CLAUDE.md                       # Developer documentation
├── scripts/classify.mjs            # npm run classify
├── scripts/eval-local.mjs          # npm run eval:local
├── scripts/summary.mjs             # npm run summary
├── scripts/lib.mjs                 # Shared helpers
├── scripts/check-tests.mjs         # Offline check of both test sets
├── test/                           # npm test
├── .github/workflows/validate.yml  # CI: offline validation and tests
├── LICENSE                         # MIT license
├── package.json                    # npm scripts and dependencies
├── package-lock.json               # npm lock file
└── README.md                       # This file
```

## 🔧 Configuration

### `promptfooconfig.yaml`
```yaml
providers:
  - id: bedrock:us.anthropic.claude-haiku-4-5-20251001-v1:0
    config:
      region: us-east-1

tests: tests.csv

defaultTest:
  assert:
    - type: is-json
    - type: regex
      value: '"category"\s*:\s*"{{expected_category}}"'
    - type: regex
      value: '"priority"\s*:\s*"{{expected_priority}}"'
```

### AWS Bedrock Setup
1. Ensure AWS credentials are configured:
   ```bash
   aws configure
   ```
2. Verify Bedrock access in us-east-1:
   ```bash
   aws bedrock list-foundation-models --region us-east-1
   ```

## 📝 Prompt Engineering Journey

The prompt evolved through 6 major iterations:

### Iteration 1: JSON Format Fix
**Problem:** Model wrapped JSON in markdown blocks
**Solution:** Explicit "Do NOT wrap in triple backticks" instructions
**Result:** 0% → 73% ✅

### Iteration 2: Add Classification Rules
**Problem:** Unclear priority boundaries
**Solution:** Added explicit classification and priority rules (13 in the current prompt)
**Result:** 73% → 79% ✅

### Iteration 3: Concrete Examples
**Problem:** Model couldn't distinguish CRITICAL vs HIGH
**Solution:** Added concrete boundary examples
**Result:** 79% → 85% ✅

### Iteration 4: Few-Shot Learning
**Problem:** Edge cases still failing
**Solution:** Added input→output examples (24 with reasoning in the current prompt)
**Result:** 85% → 91% ✅

### Iteration 5: Policy Question Clarification
**Problem:** "Why...?" questions classified as BILLING
**Solution:** Critical distinction section + specific examples; two test expectations also changed from BILLING to QUESTION, and a 50th test added
**Result:** 91% → 96% ✅

### Iteration 6: Test Expectation Fix
**Problem:** Unauthorized charge expected CRITICAL, model returned HIGH
**Solution:** Changed the test expectation to HIGH based on model behavior (see [Known Limitations](#known-limitations))
**Result:** 96% → 100% ✅

## 📖 Classification Rules

### Categories

- **BUG**: System not working as expected, throwing errors, or crashing
- **BILLING**: Issues with payments, subscriptions, invoices, refunds
- **FEATURE**: Requests for new functionality, UI changes, enhancements
- **QUESTION**: General inquiries, how-to questions, documentation requests

### Priorities

- **CRITICAL**: System outage, data loss, security breaches, users unable to complete core workflow, business-critical scenarios (production down, revenue loss, enterprise affected, team blocked)
- **HIGH**: Core functionality broken but workaround exists, limited users affected, chronic issues (days/weeks)
- **LOW**: Minor bugs, typos, general questions, ALL feature requests

### Key Rules

1. Ignore emotional language (ALL CAPS, exclamation marks, sarcasm, anger) — evaluate ONLY technical impact
2. Feature requests can NEVER exceed LOW priority regardless of tone
3. Threats (bad reviews, lawyers, competitors) should NOT inflate priority
4. Business context matters: enterprise deployments, revenue impact → CRITICAL
5. Vague messages: default to HIGH for bugs (not CRITICAL without context)
6. Policy questions ("Why...?") are QUESTION/LOW, not BILLING/HIGH

## 🧪 Test Suite

The project includes **50 test cases** covering:

### Category Coverage
- **BUG scenarios** (26): system errors, crashes, broken features, performance issues
- **BILLING scenarios** (8): duplicate charges, unauthorized transactions, payment failures
- **FEATURE scenarios** (7): feature requests with various tones and urgency
- **QUESTION scenarios** (9): policy questions, how-to inquiries, documentation

### Priority Coverage
- **CRITICAL scenarios** (10): system outages, data loss, production blocks
- **HIGH scenarios** (23): broken features, workarounds exist
- **LOW scenarios** (17): minor bugs, questions, all features

### Edge Cases
- ✅ Sarcasm ("BRILLIANT UPDATE! App crashes")
- ✅ Threats ("I'll leave bad review", "contacting my lawyer")
- ✅ Emotional language ("Everything is broken!!!")
- ✅ Business context ("team can't work", "losing $5K/day")
- ✅ Chronic issues ("broken for 3 weeks")
- ✅ Vague messages ("Crash", "I have a problem")
- ✅ Multiple languages (Spanish example)
- ✅ Policy questions vs actual billing issues
- ✅ Minimal input ("...")

### Held-Out Set

**Status: run on a local model only** ([results](#local-results-ollama)). There is no Bedrock accuracy figure for this set. Getting one makes 30 paid Bedrock calls, and whether and when to do that is the repository owner's decision:

```bash
npm run eval:holdout
```

`tests-holdout.csv` has 30 new messages that appear neither in `prompt.txt` nor in `tests.csv`. They are labelled by `homework_requirements.md` alone, not by the prompt or by model output.

| | CRITICAL | HIGH | LOW | Total |
|---|---|---|---|---|
| BUG | 4 | 5 | 2 | 11 |
| BILLING | 4 | 3 | 1 | 8 |
| FEATURE | - | - | 6 | 6 |
| QUESTION | - | - | 5 | 5 |
| **Total** | **8** | **8** | **14** | **30** |

It covers sarcasm, bugs in billing, login problems of a single user (HIGH), angry feature requests (LOW), typos, long messages, a Russian message, and prompt injection inside a ticket.

- **Expect some failures.** The prompt differs from the requirements in places (see [Known Limitations](#known-limitations)), for example on single-user login.
- **Assertions are stricter** than in the main config: the whole output must be JSON with exactly the keys `category` and `priority` and allowed values, and both must equal the expected ones.
- **Leakage check.** `npm run validate` fails if a held-out message appears in a prompt or `tests.csv`, or if any test message appears in `prompt-improved.txt`, ignoring case, punctuation and spacing. For `tests.csv` it only prints the known count (18). It does not detect paraphrases.
- **Keep it held out.** Do not copy these messages into the prompt or tune the prompt on them; once that happens, the set needs new messages.

## 📤 Expected Output Format

```json
{
  "category": "BUG",
  "priority": "CRITICAL"
}
```

**Valid Category values:** BUG, BILLING, FEATURE, QUESTION
**Valid Priority values:** CRITICAL, HIGH, LOW

## 🔍 Example Classifications

### Example 1: Sarcasm + Bug
```
Input: "BRILLIANT UPDATE! The app crashes instantly now, 10/10 job guys!"
Output: {"category": "BUG", "priority": "HIGH"}
Reason: Sarcasm ignored, crash is serious but not system-wide
```

### Example 2: Policy Question
```
Input: "Why is my subscription auto-renewing?"
Output: {"category": "QUESTION", "priority": "LOW"}
Reason: Why-question about mechanism = seeking understanding, not reporting problem
```

### Example 3: Unauthorized Charge
```
Input: "Charged for a service I never used"
Output: {"category": "BILLING", "priority": "HIGH"}
Reason: Unauthorized charge = BILLING issue, HIGH (user can dispute with bank)
```

### Example 4: System Down
```
Input: "The system is down, I can't access anything, production is blocked"
Output: {"category": "BUG", "priority": "CRITICAL"}
Reason: Complete system outage = users unable to complete core workflow
```

## 🛠️ Development

### Adding New Tests

Edit `tests.csv` and add a row:
```csv
"Your test message here",EXPECTED_CATEGORY,EXPECTED_PRIORITY
```

Then check the file offline and run the evaluation:
```bash
npm run validate
npm run eval
```

### Updating Prompt

Edit `prompt.txt` with:
- New classification rules
- Additional examples
- Clarifications for edge cases

Re-run eval to measure impact:
```bash
npm run eval
```

### Understanding Assertion Failures

If tests fail:
1. Check `npm run view` to see actual model output
2. Compare with expected values
3. Update prompt based on pattern
4. Re-run eval

## 📚 Documentation

- **CLAUDE.md**: Developer guide, GitHub workflow rules, Bedrock safety guidelines
- **homework_requirements.md**: Business rules source of truth
- **prompt.txt**: Full prompt with all rules and examples
- **tests.csv**: Test cases with expected outputs
- **prompt-improved.txt**: Prompt that follows the requirements
- **tests-holdout.csv**: Held-out test cases

## 🔐 Security

### AWS Credentials
- Credentials loaded from environment/AWS profile (never in code)
- `.env` files in `.gitignore`
- No secrets committed to repository

### Data Privacy
- Test cases use synthetic/anonymized examples
- No real customer data in repository

## 📈 Performance Metrics

```
Model: Claude Haiku 4.5 (Bedrock)
Cost per eval: ~$0.05-0.10 (50 tests)
Speed: ~250ms per test (parallel, concurrency 4)
Total eval time: ~12 seconds
Result: 50/50 (2026-09-04)
```

## 🎓 Learning Outcomes

This project demonstrates:

1. **Prompt Engineering Best Practices**
   - Few-shot learning effectiveness
   - Importance of concrete examples
   - Clear rule specification
   - Edge case handling

2. **Evaluation-Driven Development**
   - Iterative refinement process
   - Data-driven decision making
   - Test-first approach

3. **AWS Integration**
   - Bedrock Claude integration
   - Region configuration
   - Credential management

4. **Output Validation**
   - JSON validation
   - Assertion-based testing
   - Comprehensive documentation

## 🤝 Contributing

To contribute improvements:

1. Fork the repository
2. Create a feature branch
3. Update prompt.txt or tests.csv
4. Run `npm run validate`, then `npm run eval` (paid Bedrock calls) to verify
5. Submit pull request with results

## 📞 Support

For issues or questions:
- Check [CLAUDE.md](CLAUDE.md) for developer documentation
- Review [homework_requirements.md](homework_requirements.md) for business rules
- Examine [prompt.txt](prompt.txt) for classification logic

## 📄 License

MIT License - see [LICENSE](LICENSE)

---

**Repository:** https://github.com/HenadziPaliukhovich/promptfoo-bedrock-homework
