# One Teach session per research course

Approved design · 19 December 2026 · [Architecture decision](adr/0001-one-teach-session-per-research-course.md)

This historical design describes the original course workflow. Reopen saved conversations through session history on iPhone, iPad and desktop. For new work, [start a lesson with your goal and attach the papers](getting-started.md#session-progress).

## What the learner sees

Consider the course on early television exposure. Today, opening “Study design” and “Language development” starts two independent conversations. In the new flow, both appear on the same map. Other branches can share a prerequisite without having to follow one another.

1. Review the brief, exclude papers or refine the search as today. Approve the collection once. While the app prepares the plan, leaving and returning is safe.
2. The chat opens with the map ready, a short introduction and one diagnostic question in the learner's language. For example, “Wie würdest du herausfinden, ob die Fernsehzeit die Sprachentwicklung beeinflusst?” Ground any scientific premise in the approved passages. No starter message needs to be sent.
3. Answer or ask for a different starting point. The tutor uses the reply to adjust the existing map and continue. There is no second approval for the plan.
4. Say “Lass uns zuerst über die Sprachentwicklung sprechen.” The tutor changes focus within that conversation. If a distinction between study designs needs more work, the tutor can add a prerequisite and return to the original topic. The previous answer is still in view.
5. On iPhone and iPad, the opening message contains a compact, live diagram. Expand it or use **Plan** while scrolled down to see the full map with zoom and fit. Desktop uses the ordinary Teach plan surfaces. Steer teaching through chat. Viewing the map never changes the teaching focus.
6. Open **Course** from the chat for the brief, papers, one editable course note, further research and any earlier lesson history. Remove the separate roadmap, lesson picker, completion controls and lesson counter.

## What changes during learning

The tutor can adjust the order, add a missing foundation or remove unnecessary upcoming topics as the learner responds. Keep topic identities stable when their meaning survives a rewrite. A new concept gets a fresh identity. Preserve unrelated branches and their progress.

Use the ordinary Teach meanings of **current**, **visited** and **upcoming**. Topic-tagged teaching questions move the indicator. A free-text detour can change the plan without marking anything visited. Before the first tagged question the map can have no current topic. A visit never certifies mastery.

The learner must still request a search and review proposed papers before they enter the course. Keep teaching from the approved collection during a search. Show what the new evidence would change, including affected topics and open questions. If the learner has since changed the plan, check the proposal against the latest plan and refresh the preview for approval if its effects changed.

On approval, revise only the affected topics and explain the change in the same chat. A contradictory finding can bring a visited topic back into discussion. Keep old answers and versioned citations intact. Declining leaves the active plan and papers untouched. Preserve pending questions and saved replies across the review.

## Existing courses

On the first return to an approved course, create its single continuing session once, even if it had only one lesson chat. Use the approved papers already on disk. Keep original transcripts, titled notes, completion marks and citations available in read-only course history. A link to an earlier chat should still open its history and offer a way back to the active chat.

For a course with messages, give a short recap drawn from prior work, notes, completion marks and answers. Use it to choose the starting point. Invite the learner to revisit an unanswered question without replaying an old quiz or grading it. Keep prior work distinct from new teaching events and from scientific evidence. Skip the recap for an untouched course. Drafts still go through paper review.

## Implementation sequence

1. **Give the course one active session.** Change [course bindings](../src/core/contracts/research-course.ts) and [open and resume](../src/server/research-courses.ts) together. Resolve one chat per course across concurrent opens, retries and restarts. Retain the old lesson bindings for historical reads. Reject writes to historical chats, including from older clients. Make conversion recoverable before retiring access to the old workflow.
2. **Prepare the map before the first question.** Replace the linear lesson output in [course planning](../src/server/course-roadmap.ts) with short topics, meaningful prerequisite links and supporting paper references. Validate graph structure and audit coverage against approved passages. Publish the initial plan through the [ordinary session plan](../src/agent/tools/plan.ts) and transcript so both clients can see it immediately. Saving a tree alone would miss [the transcript reader](../src/core/contracts/plan.ts). Retry a failed opening without duplicating a chat, a question or a search.
3. **Teach from the whole course.** Update [context selection](../src/server/course-context.ts), [the course tutor](../src/agent/course-evidence.ts) and [its tools](../src/agent/teacher-agent.ts). Select passages by the question and relevant topics across approved papers. Keep claim and citation checks for opening, teaching and map changes. Reuse the initial map after the diagnostic. Preserve the ordinary probe and teaching phase boundaries, saved-answer recovery and existing behavior outside research courses.
4. **Update the plan when papers change.** Replace append-only lesson proposals with a review of the proposed evidence and its effects on the live plan. Verify the paper version and plan used for the preview before applying. Coordinate the update with any running turn so a late reply cannot overwrite the revision. Keep old citation targets available and preserve the last valid state on failure.
5. **Connect all entry points.** Update the [desktop course UI](../components/research-course.tsx), [chat](../components/chat.tsx), [companion session](../src/server/companion/mobile-session.ts), [iOS courses](../ios/ResearchCourses.swift) and [conversation](../ios/Conversation.swift). Reuse the [mobile diagram](../ios/web/plan.jsx) for the inline view. Update desktop and iOS help when the feature ships.

## Acceptance checks

- Replace the [test requiring different chat IDs](../tests/research-course-flow.test.ts#L81-L97) with one asserting a single active chat across approval, topic changes, simultaneous opens and restart. Verify ordinary Teach sessions still work.
- Start the example course in German on iPhone. Check the first map and question, expand the diagram, type a change of focus and continue on desktop and iPad. Verify the same transcript, map, course note and current topic on all three.
- Exercise an automatic detour, a return to a visited topic and a failed evidence check. Check that the tutor retains relevant progress, rejects unsupported content and can continue from a saved answer exactly once.
- Test zero, one and several prior chats, an unanswered quiz, an interrupted conversion and a second open from another device. Verify history, note titles and original citation pages remain accessible. Confirm that opening a course never launches a fresh paper search by itself.
- While a search runs, change the plan and leave a question open. Test refreshed preview, decline, approval and duplicate approval. Verify no unapproved paper appears in teaching, no answer disappears and a new contradictory paper can revise the relevant branch without resetting the rest.
