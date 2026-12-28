# Spaced reasoning

The [Next card](getting-started.md#what-to-do-next) offers one reasoning review a day. For more, choose **More ways to practise → Reasoning review** on the desktop home screen or on **Today** on [iPhone and iPad](ios.md). It requests one new application problem from your practice tutor, or returns to the one you started. The [Safari notebook](ipad-companion.md) follows the session open on the desktop. The native app’s **Write** button follows the session open on that device.

Only the selected chain and recent examples are added as context for that review. The tutor sees the premises and conclusion. You see the problem and can submit your thinking, ask for hints, or answer by hand. The tutor’s solution appears on conclusion. To defer without credit, dismiss the active problem on desktop or tap **Skip until tomorrow** on mobile. Select the next review when ready. Each review has its own saved practice session, so you can also ask follow-up questions.

## What comes up next

If the tutor stops before posing a problem, open the review again. It then uses the current default tutor, which you can change on the desktop. A failed provider handoff that makes a problem unanswerable releases the reservation for a fresh attempt.

- The first review becomes available two calendar days after a taught reasoning chain enters the graph. Only live teaching sources count. A chain from imported notes alone is excluded. Lessons without extracted chains have nothing to schedule.
- The order is: a review you are working on, then introduced chains that are due, oldest first, then new chains. A review you opened on an earlier day, more than 12 hours ago, and never sent any work for goes to the back. It isn’t counted as skipped. When its turn comes, the same session opens again.
- The queue introduces up to five new chains each day across all devices. The **new** count is limited to the remaining daily allowance.
- After independent applications, the gaps are 4, 7, 16 and then 30 days. A successful reconstruction schedules a follow-up two days later without advancing the application interval. A hint, error, surrender or retest brings the chain back tomorrow. An execution or careless slip moves the interval back one step. Other assisted attempts reset progression. A skip without help defers until tomorrow without moving up or down. A separate tutor reply to submitted work before the verdict or dismissal counts as assistance, even if it was only a clarification. The one exception is the tutor’s fixed request to write an unreadable handwritten line again.
- Dates use the desktop’s local calendar. The intervals are practice defaults. They are separate from flashcard schedules.

The desktop rebuilds progress from saved practice sessions. Refreshing or opening one on another device cannot count the same result twice. Deleting a review session removes its evidence, which can change the schedule. Removing the last teaching source removes that chain from the queue. Generating or discussing a problem uses your configured tutor provider. Checking what’s due makes no model request.

## How the tutor chooses a task

The first review normally asks for an application. Missing the cue leads to reconstruction, choosing a competing method leads to a contrast case, and an incorrect assumption leads to a changed premise. An execution slip calls for a precise retry. After independent work, the tutor varies the setting. The mode stays with the reserved review across devices. The latest incorrect lesson check can redirect a review when its only linked concept is the conclusion. Work on another chain and ordinary practice inform progress without changing the reserved task. Only a scheduled review changes its due date.

Open **Progress** on any device to inspect dated attempts, filter confident errors (90% and above) and prepare practice. Scheduled attempts are attached to the conclusion. Ordinary problems with a single target and lesson checks whose explicit tested statement matches exactly one proposition or alias from that lesson can also be linked. **Answers** lists the latest 1,000 observations, including checks without a link. Predictions are excluded. Mixed practice draws on up to six taught concepts, favoring difficulties, connections and more than one lesson where available. It leaves out today's recorded re-entry targets and cards already rated today when that history is available.

The summary describes recorded work. A delay is the elapsed time between logged attempts at the same chain, without a guarantee that the learner did no other studying. A confident error suggests a question to investigate. The tutor can review the reasoning in detail in a regular lesson or practice session.

## What a review tells you

A review outcome sets the next date. For a fuller picture, ask about [understanding, retention, independence and transfer](teaching-methodology.md#2-four-dimensions-of-successful-learning). A tutor in a spaced review can discuss the work in that chat. For a comparison across dates, ask in a regular lesson or practice session with **Settings → Agent → Tools → Session tools** enabled. A missed calculation after choosing the right method in a new setting can still show transfer.

## Short reviews during teaching

During a Teach lesson the tutor can revisit a previous plan topic at a transition, then return to the current step. This works even before knowledge graph extraction. Reviews use an open explanation or a fresh application problem, including in multiple-choice mode. Rate how sure you are before submitting if you like. The tutor compares the answer to its committed solution and records independence, assistance, partial reasoning, a gap or a misconception. Unscorable responses receive no credit. Dismissing a review defers it. The tutor checks what is due on your next turn, so you can finish a thought or leave a session without a timer interrupting you.

Open **Progress**, then choose **Forecast** below the forgetting curve. The bars show observed independent successes and totals by delay, split by whether the previous review succeeded independently. Expand a topic to compare actual gaps, grades and confidence. Select an exam date for an estimate at local noon assuming no further study. The date is local to this view.

The starting interval is 15 minutes at a target of 80% independent success. The estimate uses exponential decay, with probability 0.8 raised to the elapsed time divided by the estimated interval. A small correction from each scored delayed prediction adjusts the starting interval across lessons. Each topic in a lesson has its own multiplier. A successful delayed retrieval lengthens the interval according to elapsed time and confidence. A missing rating counts as 50%. Assistance or an error shortens it. Immediate lesson checks reset the elapsed time without counting as delayed successes. Review gaps run from the previous answer to when the next question was posed. Skips, predictions, probes and ungraded written answers supply no success evidence.

Eligible delayed session checkpoints also enter the curve, including those scheduled around a target date. An independent success after at least 24 hours on a checkpoint or scheduled review sets a lower bound on the estimated interval from the gap you demonstrated, capped at 180 days. A later scored setback removes that bound. After a review, partial or assisted answers retain 65% of the current interval. A miss or misconception retains 35%. This applies even when the setback happens during ordinary practice.

These estimates are heuristics. They measure performance on the sampled tasks, including difficulty applying an idea, and cannot identify the exact time something was forgotten. Lessons keep their own topic IDs. Reopening the same lesson continues its schedule. Removing a lesson also removes its observations. Flashcards and the separate day-based Spaced reasoning queue keep their own schedules.
