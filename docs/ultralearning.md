# Ultralearning and Learning Harness

**Keep the tutor. Give learners a way to prove they can use what they learned.** For an understanding goal, explaining an idea from memory can be the whole task. For a performance goal, such as evaluating a new paper, that explanation is one step. Let the learner name the work they care about, try it, practice the part that broke down and return to a fresh example of the whole task.

This review covers the local Learning Harness source and default tutor instructions at revision `2734bad1`. The ratings below describe product support. They do not measure learning outcomes or guarantee how a model follows its instructions. The changes are proposals.

## What fits today

| Principle | Fit | Evidence in Learning Harness and the remaining gap |
|---|---|---|
| Metalearning | Partial | The [probe](../src/agent/prompts/prober/10-probe-doctrine.md) finds the learner’s starting point. The [plan](../src/agent/prompts/teacher/10-planning.md) maps prerequisites and [research courses](research-course-session.md) let learners approve papers. Let learners also choose a representative task and the standard they trust. |
| Focus | Partial | [One step at a time](../src/agent/prompts/teacher/20-teaching.md) and [learner-paced pauses](../src/agent/prompts/practice/00-base.md) help manage attention. Preserve longer uninterrupted attempts when the goal involves sustained work. |
| Directness | Depends on the goal | [Practice](../src/agent/prompts/practice/10-doctrine.md) accepts outside problems and [Coding Questions](../plugins/coding-questions/README.md) runs tests. This can closely match an exam or a coding exercise. [Today](../components/study-today.tsx) mostly starts from concepts. It does not routinely return the learner to the original performance goal. |
| Drill | Strong within a problem | [Review selection](../src/core/spaced-reasoning.ts#L136) distinguishes a missed cue, a wrong method, a bad assumption and a slip. Connect that targeted work back to a complete task across sessions. |
| Retrieval | Strong | [Written checks](../src/agent/prompts/teacher/30-question-principles.md), [optional re-entry](re-entry.md) and [mixed practice](../src/core/study.ts#L132) ask learners to retrieve or choose an idea. Protect the first attempt from hints that name the method. |
| Feedback | Strong in structured tasks | [Practice](../src/agent/prompts/practice/00-base.md) commits a solution before an attempt and [records help and errors](../src/agent/tools/practice.ts#L179). For open work, compare against evidence such as the paper, a rubric, a test result or a reviewer’s comments. |
| Retention | Strong | [In-lesson reviews, day-based reasoning practice](spaced-reasoning.md) and optional flashcards already address different timescales. Add delayed attempts at the target task where useful. Keep estimated recall separate from observed performance. |
| Intuition | Strong | [Predictions](../src/agent/prompts/teacher/28-predictions.md), changed premises and [optional teach-back](../src/agent/prompts/teacher/05-method.md) require learners to explain how an idea works. Preserve them. |
| Experimentation | Limited | [The tutor adapts](../src/agent/prompts/teacher/10-planning.md#L27) and [practice varies the problem](../src/agent/prompts/practice/10-doctrine.md). Give learners a way to try two strategies and compare later independent work. |

## What to change first

### 1. Carry the intended task from Teach into Practice

When a learner names a skill, ask only for missing information. What will they actually do, under what conditions, and how will they tell whether it worked? Reuse a real prompt or sample where possible. If the goal is curiosity or explanation, keep the current path. A [Teach lesson can already end](../src/agent/prompts/teacher/05-method.md) once the learner demonstrates the reasoning.

Offer a short first attempt before explaining the relevant method when the learner has enough background. For a novice who cannot start, offer a worked example or partially completed task. Then try another case without hints. [Young’s later AI guidance](https://www.scotthyoung.com/blog/2026/07/22/we-need-guidelines-for-learning-and-ai/) explicitly allows help between independent attempts. His advice is tentative. It supports keeping both guided teaching and independent practice.

### 2. Make the next attempt answer the learner’s question

The [practice instructions](../src/agent/prompts/practice/10-doctrine.md) already call for retesting mistakes on fresh problems. Extend this across sessions. After a focused drill, offer a new complete task under the original conditions. If the learner stops, make it resumable from Today. Respect the learner’s choice to move on. Keep [understanding, retention, independence and transfer](../src/agent/prompts/shared/17-learning-evidence.md) separate.

**Example for a research course.** The learner wants to judge whether a paper supports a causal claim. They can consult the paper, with no tutor hints. Before seeing a summary, they write a short verdict and cite the relevant method. They mistake a group difference for a causal effect. Practice just the distinction between assigned and self-selected groups using two short methods sections. Then offer a different paper the learner has approved, without naming that distinction. Compare the new verdict to the design, cited passage and a plausible alternative explanation. A week later, try another paper. If no comparable paper is available, leave the question open.

For a pilot, compare the first and later attempts against the same criteria. Record how much help was needed and the actual delay. Report how many learners tried the follow-up separately from how many succeeded independently. A skipped attempt leaves the outcome unknown. A new task in the intended setting checks direct performance. Choosing a method in a substantially different setting can also demonstrate transfer.

### 3. Fix a specific gap in Today’s recommendations

I replayed two synthetic, single-concept checks at 95% confidence with no previous history, using the [fixture](../tests/helpers/session-query-fixtures.ts), [answer handling](../src/core/question-core.ts) and [study report](../src/core/study.ts#L58). Both counted as confident misses. An incorrect quiz answer received priority 3 and a counterexample. A written explanation graded as a misconception received priority 0 and the generic application prompt.

The written branch records the grade but omits the practice focus. [Ranking](../src/core/study.ts#L116) takes the latest observation with a focus, so an older recommendation can also survive a newer written misconception. [Today](../components/study-today.tsx#L19) features priorities above 1. This finding concerns the recommendation, separate from [in-lesson scheduling](../src/core/retention.ts).

I would route an unambiguously linked written misconception to a counterexample and a missing step to reconstruction. Test both against prior successes, ambiguous links and unscorable answers. An unscorable response should remain unknown.

### 4. Try learner-led experiments once whole tasks are comparable

Let the learner vary one thing, such as sketching a study design versus writing a verbal summary. Compare a few similar, unfamiliar papers after similar delays with the same rubric. Use the results to choose what to try next. A small personal comparison cannot isolate the effect of the strategy. A timer or another review queue can wait.

## Young’s framework and supporting research

Young describes [ultralearning](https://www.scotthyoung.com/blog/ultralearning/) as intensive, self-directed learning. The learner chooses the goal and takes responsibility for how to reach it. The guide follows [Young’s own account of the nine principles](https://www.scotthyoung.com/blog/2026/04/29/ultralearning-ai/) in his 2019 book.

### What Young recommends

1. **[Metalearning](https://www.scotthyoung.com/blog/2025/04/08/3-questions-meta-learning/)**. Study how experts organize the subject. Map what you need to remember, understand and do. In calculus, Young distinguishes knowing the derivative of sine, understanding a limit and applying the chain rule.

2. **[Focus](https://www.scotthyoung.com/blog/2018/07/12/guide-to-focus/)**. Set aside time for sustained attention and remove predictable interruptions. Young suggests leaving your phone in another room and agreeing with others on when they can interrupt you.

3. **[Directness](https://www.scotthyoung.com/blog/2020/04/03/practice-loop/)**. Practice the task under the conditions in which you want to perform it. To learn conversational Spanish, Young [spoke Spanish even with his roommate](https://www.scotthyoung.com/blog/2013/10/11/learning-spanish/) while living in Spain.

4. **[Drill](https://www.scotthyoung.com/blog/2016/08/26/ultralearn-portrait-drawing/)**. Isolate a weak component, practice it repeatedly and check it in the whole task. Young paired a daily finished portrait with quick line drawings so he could practice placing facial features without spending time on shading.

5. **[Retrieval](https://www.scotthyoung.com/blog/2015/06/22/stop-forgetting/)**. Practice producing what matters from memory. Young suggests turning a chapter’s main idea into a question, noting the page number and trying to answer later before checking the text.

6. **[Feedback](https://www.scotthyoung.com/blog/2019/01/24/how-to-get-feedback/)**. Seek information early enough to change the next attempt. Young [overlaid the reference photo on his sketches](https://www.scotthyoung.com/blog/2016/08/26/ultralearn-portrait-drawing/) and marked misplaced features in red. He could see exactly where the proportions were off.

7. **[Retention](https://www.scotthyoung.com/blog/2014/10/06/maintain-language/)**. Plan how to keep using a skill after intensive practice ends. Young booked a weekly conversation in each of five languages so maintenance would continue even when he had no chance encounters with speakers.

8. **[Intuition](https://www.scotthyoung.com/blog/2026/04/29/ultralearning-ai/)**. Test understanding by explaining the reasoning yourself. Young’s version of the Feynman technique is to write out a solution to the exact problem that stumped you as if teaching someone else. Where the explanation breaks down, revisit the material and try again.

9. **[Experimentation](https://www.scotthyoung.com/blog/2016/08/26/ultralearn-portrait-drawing/)**. Vary how you practice and compare what each approach lets you learn. Young’s 20-second sketches showed head width and eye level. Moving to four or five minutes per sketch let him judge finer details such as eye size.

### What the evidence covers

Young’s projects illustrate his advice. They cannot establish which changes caused his progress. Individual techniques can be tested separately. In [two experiments by Roediger and Karpicke (2006)](https://doi.org/10.1111/j.1467-9280.2006.01693.x), students who restudied passages recalled more after five minutes. Students who practiced free recall remembered more after two days or a week. That result supports retrieval practice for delayed recall of prose. The experiments did not evaluate the nine principles as a package.

[Pan and Rickard’s meta-analysis](https://pubmed.ncbi.nlm.nih.gov/29733621/) found that retrieval practice can improve performance on different tasks, with substantial variation by task and conditions. That makes a fresh performance sample useful when transfer matters. In [Bastani and colleagues’ high-school mathematics experiment](https://pmc.ncbi.nlm.nih.gov/articles/PMC12232635/), unrestricted GPT assistance improved practice performance but hurt subsequent unaided performance. A tutor with safeguards largely mitigated the loss. This result is specific to that setting. It gives a reason to check independent performance in Learning Harness without assuming what the result will be.
