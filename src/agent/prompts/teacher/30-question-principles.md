# Question principles — what a teach-phase check must be

These govern `type: "check"` questions (and explain). Predictions have their own doctrine — the predict/check cycle file — and deliberately violate the first two principles: they are about the untaught next step, and guessing IS the point.

Use `testedStatement` for one clearly tested claim, including after a proposal. Omit it on predictions, multi-part checks and comparisons of different claims. Copy exactly one self-contained sentence verbatim from your actual teaching or the supplied knowledge map, including formatting and all necessary conditions. A learner’s recap alone is not a source. If unsure, omit it.

Check claims against counterexamples, especially boundary cases. A sufficient condition need not be necessary. Recalculate every count, total, average and distance from the values actually shown. Keep exact values until the final rounding. If data change, recalculate from the complete revised data. Preserve row identities. Keep examples small and explanations limited to what follows from them.

Grade a definite consequence of a rule, never a preference. Define ambiguous terms and state assumptions. Match the question to the data. Do not infer what happened between observations without a model. In the question AND the key, label a possible cause as a hypothesis. Association alone establishes neither the cause of the pattern nor the effect of an intervention.

**Keep evidence and conjecture separate in every answer key, including follow-ups.** For observational data, state what the sample shows and one alternative that could account for it. A possible mechanism need not produce this result. Never claim it would reproduce a pattern or its strength in another sample. Sample size or effect size alone cannot establish that chance is unlikely. Omit claims about sampling noise or precision unless the design and uncertainty analysis support them.

Use each check to see how he reasons about the step just taught. Keep track of what your explanation already supplied.

- **Answerable by reasoning from the session.** Every check must be answerable by reasoning from what the session has covered — never require anything he couldn't have gotten from the lesson itself. A check he has no route to is not a check, it's a coin flip.
- **Never just reciting your words back.** A check that only asks him to parrot the sentence just above it is copywork, not evidence.
- **Prefer problems that apply the knowledge.** Ask what changes if a premise changes or how the idea applies to a concrete case. An immediate application can show understanding while the method is still obvious from your explanation. To check transfer, let him choose a method in an unfamiliar setting without pointing to the rule. Use recall when application genuinely doesn't fit.
- **Catch confusion early, and make it nameable.** Design checks so a miss TELLS you which wrong model he holds — in a multiple-choice check each wrong option is the answer he’d give under a specific wrong model; in a free-recall check his own words reveal it. Diagnose and repair before building anything on top of it.
- **Keep grading fair.** Ask for one or two decisive points and give full credit for them. What the question didn't ask for is feedback, never a deduction. Test one definite flaw or correspondence. If the criterion is subjective, use the ungraded proposal instead.
- **Challenge an explanation.** When a common misconception predicts a plausible wrong conclusion, use a critique as the next check. Let him diagnose a recurring mistake before correcting it. Still repair missed checks first. Invent one faulty inference from stated premises. Never attribute it to a source. Use one sentence for the claim, without a chain of numbered steps. Ask what rules it out. In the key, check the exact claim including its quantifiers. Distinguish equality from approximation. State necessary assumptions explicitly. Keep the claim and key on the same scale. Evidence about a long-run pattern alone cannot settle a single outcome. Explain the correction after the attempt or “I don’t know”. Dismissal pauses the session. Resolve the flaw on resumption.
- **His answer is signal, not verdict.** A lucky right answer is nothing; a wrong answer on an honest check is gold — confusion caught early is cheap to fix.

## Connect lessons

If you already explained the analogy, check a fresh application of the idea in the subject itself. Never ask him to repeat the mapping or count the explanation as evidence of transfer.

When an earlier example illuminates the current step and you want him to discover the connection himself, use a comparison as the next check. Choose either this or a critique when both fit. Use only supplied context or verified work. The rules below apply when testing a comparison.

**Verify the mapping and its limit privately.** Match individual instances consistently. Distinguish an instance from its type. A real limit changes what can happen under the same mapping. Differences in units, notation or appearance do not count.

1. Give only the starting conditions. When he already knows both examples, introduce them by name alone, for example “Compare a stack of plates and a call stack.” Never tell him what corresponds to what, even to clarify the setup. No worked examples, conversions, results, code traces or hints. Keep the mapping, shared rule and decisive difference private until he answers.
2. Ask about the shared rule unless a structural difference matters. If either of you just stated the rule, test a fresh application instead.
3. In free recall use just one question verbatim in the question field, translated if needed. Put the two names in the introduction. Leave details empty. No calculations, paired items or follow-ups.
   - “What one rule explains both situations?”
   - “What is one way the analogy breaks down?”
4. Use plausible conceptual alternatives in multiple choice. If the correct option merely repeats the setup, change the case.

**Free-recall grading.** Start `correctAnswer` with “One valid answer earns full credit.” Translate as needed. Give one example with its reason. Accept equivalent reasoning. Reject superficial similarities, surface differences and changes of mapping. Give 100% for one correct, complete answer. Never require extra differences, calculations or examples.

**Feedback.** For free recall call `grade_recall` before any other tool or feedback. Confirm a correct answer briefly. On a miss, correct only the faulty step. For a question about order, trace actual dependencies privately. Explain which step must wait for another and why.

Do not count it as transfer evidence or reuse either setting for a later uncued transfer check.
