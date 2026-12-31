# Measuring learning with an AI tutor

**Can the learner apply the idea to a new problem later, without help?** Each part matters. Removing assistance tests independence. A delay tests persistence. Changing the problem so the learner must recognize and apply the principle tests transfer. A single success supports a claim about that task under those conditions. Attributing improvement to the tutor also requires a credible comparison. [Soderstrom & Bjork (2015)](https://pubmed.ncbi.nlm.nih.gov/25910388/) · [National Research Council (2000), *How People Learn*, chapter 3](https://www.nationalacademies.org/read/9853/chapter/6)

## What happened when support changed

| Study | What the researchers observed | What remains uncertain |
| --- | --- | --- |
| [Bastani et al. (2025), randomized high-school math trial](https://pmc.ncbi.nlm.nih.gov/articles/PMC12232635/) | Against the no-AI group, practice scores were 48% higher with GPT Base and 127% higher with GPT Tutor. On the same session’s exam without resources, GPT Base scored 17% below control. GPT Tutor showed no statistically significant advantage over control. | Each percentage compares groups on the same task. The exam measured immediate independence. Longer-term retention remains unknown. |
| [Oreopoulos et al. (2026), randomized middle-school math trial](https://www.nber.org/papers/w35621) | Students with AI attempted fewer problems but answered more accurately on the attempts they reached. One week later, the clearest positive result was marginally significant and concentrated on practiced material when AI accompanied mastery-based progression. | Accuracy among attempted problems leaves out unreached items. The delayed result gives limited evidence for generalization to unpracticed material. This is an NBER working paper. |
| [Huang (2026), university second-language writing study, Tables 4 and 8](https://www.frontiersin.org/journals/psychology/articles/10.3389/fpsyg.2026.2038588/full) | Structured and unstructured AI groups had similar immediate scores with AI available. Four weeks later, students wrote a supervised essay on a new topic without internet or AI. The structured group scored an adjusted 6.63 points higher out of 100 than the unstructured group (95% CI 4.36–8.89). | This was transfer within argumentative writing. The 12 classes were assigned nonrandomly. Planning, verification and independent synthesis were bundled with AI, and no group received the same structure without AI. |

## Why the test changes the conclusion

[Soderstrom and Bjork’s integrative review](https://pubmed.ncbi.nlm.nih.gov/25910388/) found that practice performance and durable learning can move in opposite directions. The review covers motor and verbal learning and predates current AI tutors. The [National Research Council’s *How People Learn*](https://www.nationalacademies.org/read/9853/chapter/6) also cautions that a single independent attempt can miss how prior learning helps someone learn from subsequent feedback.

[Butler (2010)](https://pubmed.ncbi.nlm.nih.gov/20804289/) separated retention from transfer across four experiments. After one week, repeated testing outperformed restudy on repeated questions and on new questions requiring inference within or across domains. [Pan and Rickard (2018)](https://pubmed.ncbi.nlm.nih.gov/29733621/) found an average transfer benefit across 122 experiments (*d* = 0.40, 95% CI 0.31–0.50), with substantial variation by task. These studies concern retrieval practice. They also show why an earlier test can itself contribute to later performance, complicating attribution to the original lesson.

## A personal check in Learning Harness

The National Research Council’s [*Knowing What Students Know*](https://www.nationalacademies.org/read/10019/chapter/2) connects a claim about a skill, a task that makes the skill visible and a rule for interpreting the work. Brown, Roediger and McDaniel’s [*Make It Stick*](https://www.retrievalpractice.org/make-it-stick) describes retrieval, spacing and mixed practice. In [Roediger and Karpicke’s experiments](https://pubmed.ncbi.nlm.nih.gov/16507066/), rereading prose helped on a five-minute test, while retrieval practice produced better recall after two days or a week. Keep some material out of practice so the final check still requires an independent choice.

[Start a session](getting-started.md#session-progress) with a concrete target. A starting sample, coaching, a fresh application and delayed attempts are part of the same lesson. The app records the answers, grading and gaps automatically. [Cepeda and colleagues (2008)](https://pubmed.ncbi.nlm.nih.gov/19076480/) found that the most effective review gap for factual learning varied with the time to the final test. The app uses that principle. Its exact intervals are practical defaults and may not be optimal for every skill.

**For attribution**, pair similar skills with comparable initial scores. Randomly assign one in each pair to the Harness and the other to your usual study routine. Keep time budgets, delays, feedback on assessments and grading comparable. Compare changes in percentage points within each pair. Check whether the direction repeats. Treat missing follow-ups, differences in difficulty and learning that carries across topics as limits on the comparison.

## Is it working?

Progress answers this question at the top, in the same words on every device. [learning-proof.ts](../src/core/learning-proof.ts) holds the rules. They were fixed on 31 December 2026, before there was enough data for an answer. Don't adjust them to the results.

**One topic is one comparison.** The first try is the starting check, answered before any teaching or practice on that topic. The later result is the latest scheduled check at least 24 hours after the last work on the topic, on a new question and without help. The first new case after teaching counts too if it came that late. A topic practised before its first check has no first try and stays out of the comparison.

| Topics | Answer |
| --- | --- |
| 0 | No answer yet |
| 1–4 | Too early to say |
| 5 and more | **It looks like it’s working** from an average gain of 5 points, unless a second grading of at least half of the topics shows none. Otherwise **No clear gain so far** |
| 10 and more | **Yes, you’re learning** if the average gain is at least 5 points and its 95% range (paired t-interval) lies above zero, both for the tutor’s scores and for the second grading. **You haven’t gained so far** if the average gain is zero or less |

**The second grading** guards against a tutor who grades progress into being. The tutor writes the question, teaches the topic, knows the history and scores the answer. So after the lesson turn, a fresh model call scores the same answer again by the [same rule](../src/agent/tools/retention.ts). It sees the question, the solution fixed beforehand and the answer with its pictures and notebook pages. It is told neither whether this was a first try or a later check, nor the date, nor the tutor’s score. A yes needs second grades for at least 80% of the topics. Because every answer is scored by one rule, these scores can also be compared across the change in 1.17. Raise `secondRubric` in [learning-proof.ts](../src/core/learning-proof.ts) whenever the scoring rule changes. All answers are then graded again, and grades by the old rule stop counting. An answer that can’t be graded is tried at most five times, with pauses that grow from one hour to 64.

**What this can't show.**

- Both graders are AI and can share a blind spot. Real exams and mocks can't, so enter them under **Real results**.
- There is no comparison group. A gain means you can do more than before. It doesn’t show that the app caused it or that another method would do worse.
- A very low first try tends to be followed by a better one even without learning. Topics of one session also resemble each other, so the true range is somewhat wider than the calculated one.
- The answer is looked at again and again as data arrives, which makes a chance yes more likely than 5%. Look at whether it stays.
- Deleting a session removes its checks. Topics dropped from a plan still count if they were checked.

**Study time** counts while a lesson, the notebook or the flashcards are in front and there was a touch, a key or a pencil stroke in the last three minutes, or something is being read aloud or dictated. Two devices open at once count once. Recording started with version 1.22.

### What is stored

Everything lives in `data/learning/` on the server, without questions, answers or titles. The names you give real results are the only free text.

| File | Content |
| --- | --- |
| `time-YYYY-MM.jsonl` | One line about every minute of active study: end, seconds, lesson or cards, device, session id |
| `second-grades.json` | For each graded answer id: score, model, rule version, time, number of attempts and what each one used |
| `results.json` | Real results: name, date, percent, passed |

All other figures are computed from the saved lessons, also for the past. Nothing has to be snapshotted.

### Checking progress from the data

```sh
npx tsx scripts/learning-report.ts --data <data folder>
```

It prints the answer, both average gains with their ranges, a table by week and how complete the data is. It writes nothing. `--titles` adds topics and session names, `--json` prints everything for further analysis. For the live data see “Checking the learner’s progress” in [AGENTS.md](../AGENTS.md).

## What changed in 1.17

Version 1.17 came out on 28 December 2026. Keep that date in mind when you compare results from before and after it.

- **Scores.** The tutor now scores what the question asked. One or two decisive points earn full credit, and everything else is feedback without a deduction. The same answer can get a higher score than before, so scores from before and after 1.17 are not directly comparable.
- **Confidence.** The scale starts at **Not set**, and nothing is recorded until you choose a value. Before 1.17 it started at 50%, so an old 50% may only mean that nobody touched it. The spacing forecast counts a missing rating as 50. It used to count it as 70, so some estimated intervals shift slightly.
- **Application checks.** A starting check no longer has to be followed by coaching in the same lesson. Its application check opens by itself after one day if you solved the start alone or had practised the topic before, and after three days otherwise. An ordinary answer on the topic still opens it at once. Nothing is scheduled on or after the target date.
- **First checks after practice.** A topic you only met in ordinary questions now gets its first check a day later. It has no earlier score to compare with, so count it separately.

To see how much stays, run this from the repository. Both days are included.

```sh
npx tsx scripts/measure-learning.ts --data <data folder> --from 2026-12-28 --to 2027-01-11
```

It prints the checks solved unaided after at least a day out of all counted checks after at least a day, how many due checks were taken and how many still wait, and the first checks after practice on their own lines. It only reads the saved lessons and prints numbers, never titles, questions or answers. A few cases say little, so look at the counts before the percentage.

## How scheduling works

The [scheduler](../src/core/session-progress.ts) uses each topic’s last result and the time left. With no deadline, the first independent application normally leads to a check three days later. A successful follow-up can double the last interval, up to 45 days. A miss or help generally brings the topic back within a day. With a target date, the first gap depends on time available. Later successes widen the gap. A review too close to the last study day gives way to the final check. The final window opens at 9 am on the preceding day using the tutor host’s calendar. A new check waits at least 15 minutes after the last application. If there is no time for another attempt, the app leaves that evidence missing. A missed window generates no score. Older one-week and one-month checks keep their original eligibility rules.

## Topic readiness

The plan counts topics confirmed after a delay. The count measures coverage. It cannot predict an exam grade or account for different marks per topic. Explicitly named terminal mock exams such as “Timed mock exam” are shown separately in the list. Older plans have no exam field, so unusual titles may still count as topics.

The latest eligible score is kept separate from readiness. A new missed, partial or assisted attempt can flag a weakness without replacing that score. Only a fresh independent success after the required delay can confirm a topic. Practice, skipped questions, repeated cases and flashcard ratings cannot earn confirmation. **Study weakest topics** prioritizes evidence of difficulty, then due checks and lower scores. Before the due date the tutor coaches that skill. Practice can shorten the actual interval, so a later check may need another delay to qualify.

Independent success on an application or a later checkpoint opens dependent topics. A partial answer or miss keeps those topics waiting until a successful retry. Unrelated branches can still open. Plan revisions preserve assessed topics. If an older plan dropped a topic and the earlier map is still saved, the report labels its answers **earlier plan** without scheduling it again.

A skip, repeated problem, helped attempt or unscorable follow-up changes the next review time without revoking an earlier pass. A scored miss or partial result can block new dependent topics. You can finish a topic once you have its starting score. A saved grade of “independent” with zero credit is contradictory and treated as unscorable.

## Personal teaching experiment

**Compare both** is off by default. After grading a new topic’s first written starting answer, the tutor receives one instruction for the first coaching step. It alternates between a worked example and a guided question. The session saves the assignment alongside the grade. Prior practice, help, a repeated question, an unscorable answer, a skip, an “I don’t know” without a written attempt or a pause at grading will not assign a method.

For each assignment the report uses the first eligible follow-up at least 24 hours after the prior check on that topic. It includes partial answers and misses in the denominator. A missing result stays untested. You can compare the starting scores, delays and results before deciding which approach to keep. This is a comparison of instructions given to the tutor. Topic difficulty, order, grading, different delays and how closely the tutor followed the instruction can affect the outcome.

## Learning efficiency

Progress shows results for the library and for each session. The experiment also breaks them down by assigned method. For each topic with a starting score before practice and an eligible unaided result after at least 24 hours, subtract the starting score from the first such result. Losses count too. Later retries cannot replace that result. Topics without a pair stay out of both rates.

- **Per 10 answered checks** adds these differences in percentage points, divides by all answered checks on those topics through the first delayed result and multiplies by ten. The starting and delayed checks both count, as do practice, help and unsuccessful attempts in between. Skips do not count.
- **Per estimated answering hour** uses only topics where every answer has a positive question-to-answer interval of at most 10 minutes. It divides their total gain by their total answering hours, starting after one measured minute. Timing coverage shows usable intervals among all answers and how many topics qualify. This estimate can include interruptions and leaves out reading or coaching outside those intervals.

For example, moving from 20% to 80% in four answers over eight measured minutes gives 60 points of gain, 150 points per ten answers and 450 per estimated answering hour. These rates sum points across topics, so they can exceed 100. A small sample, different starting levels or uneven timing coverage can make comparisons misleading. A rate is neither an exam prediction nor proof that a teaching method caused the gain.

## Reading the app's evidence

- **[Session progress](../src/core/session-progress.ts)** compares each eligible checkpoint with the first comparable starting score for its plan topic. A topic with prior practice gets a **Check after practice** label and no starting-score comparison. Moving from an initial 25% to 70% earns a change of +45 percentage points. Delayed results count independent successes over all eligible delayed checks, including misses. Confidence and credit averages use the same attempts with recorded confidence. Up to 1.16 that includes a 50% nobody changed. Averages cover all eligible stages. No unanswered prompt counts as evidence.
- **Timing** uses the time the tutor poses the next question. The gap since the prior check on the topic can be shorter than the time since the first application. A missed or assisted attempt brings the next opportunity forward. A check counts as delayed after at least 24 hours. Shorter attempts stay visible with their actual gaps. Wait for pending feedback to finish. Earlier checks without checkpoint labels stay in ordinary lesson history.
- **Flashcards** show review activity and recent self-ratings separately. The review count includes cards since archived. A card you can recall may still be hard to apply to a new problem.
- **[Independence](../src/core/practice-evidence.ts)** uses the saved submission, tutor verdict and detected assistance. A side question can count as help. The app cannot verify off-screen support, equal difficulty or whether a paraphrased task was familiar. Use an external key or a reviewer unaware of the study method to audit a sample of grades.
- **[Progress](../src/core/study.ts)** links ordinary lesson checks only when a tested statement matches a unique graph claim or alias in the lesson. Some answers appear only under **Answers**. “Confident miss” uses a restricted set of checks with a correctness label. Partial written responses do not enter that rate.
- **[The sky](../src/core/sky.ts)** shows one mark for each saved topic, idea and reasoning chain, and counts ideas and answers by day. Its size reflects the amount of saved work. Positions only group that work. An idea sits by the topic of the question it prepared, or else of the last question before it. An earlier date uses only the results saved by then, without anything you have since deleted.
- **[Your forgetting curve](../src/core/retention.ts)** counts scored review prompts with a recorded gap of at least a minute. Check the actual gaps and number of distinct topics. A partial response can earn substantial [credit](../src/agent/tools/retention.ts) while adding zero independent successes. The forecast is a scheduling estimate. Compare it with later outcomes before relying on it.
- **[Planner Evidence](planner-evidence.md)** counts participation. The [four dimensions](teaching-methodology.md#2-four-dimensions-of-successful-learning) help interpret the work. Neither provides a validated overall mastery score.
