# The theory of learning and teaching

*This is the teaching philosophy behind LearnHarness, originally formulated on 24 September 2026. The [tutor instructions](../src/agent/prompts/README.md) put it into practice.*

## 1. Two knowledge states

A session is bounded by two states:

- **Current understanding** — what the learner can reason from now. An idea may feel obvious to them. How they explain it, use it or spot a contradiction tells the teacher which connections are safe to build on.
- **Goal understanding** — the target of the session: what the learner wants to hold that they don't yet. It is often hard for the learner to articulate; pinning it down is part of defining it.

The probing phase defines both states precisely: it brackets the current understanding (what is held, and where it ends) and makes the goal concrete. Teaching then moves the learner from the first state to the second.

## 2. Four dimensions of successful learning

When an idea clicks, the learner has a reason to think they understand it. To see what they can do with it, ask four questions. Each has its own evidence, and the answers can change at different times.

| Dimension | Learner's question | What to look for |
|---|---|---|
| **Understanding** | Does this make sense to me? | I can explain why a step follows, show it in a drawing or work out what changes when a premise changes. Confidence and a correct choice alone leave the reasoning open. |
| **Retention** | Can I reconstruct it weeks later? | After a known gap, I can rebuild the reasoning before seeing a reminder or solution. Report the interval actually observed. A retry today leaves retention over weeks untested. |
| **Independence** | Can I use it without assistance? | I can carry out the relevant steps before a hint, worked example or answer gives them away. Separate the moves I made myself from the ones I completed with help. |
| **Transfer** | Can I recognize when to use it in a new situation? | In a meaningfully different setting, I choose the relevant idea and show how it fits before anyone names the method. Changing only the numbers leaves that choice untested. |

A lesson can finish when the learner has shown the reasoning behind today's goal. Check the other dimensions when there is a real opportunity. A single attempt can supply evidence for several of them. There is no need to run four tests, keep a lesson open for weeks or combine the results into a score.

### What a progress summary looks like

Suppose a learner asks how they are doing with quantities that change over time. Their work might support this summary.

> **Understanding.** On 3 March you explained why a tank can still fill while the drain is open.
>
> **Retention.** On 17 March you reconstructed the rule from memory after two weeks.
>
> **Independence.** On 17 March you set up the calculation yourself. You needed a hint to put both rates in the same units.
>
> **Transfer.** Untested. In the queue problem on 18 March I told you which rule to use.
>
> **Next check.** Try a new situation with rates in different units. Choose the method and set it up before asking for a hint.

Use the learner's own dated examples when available. If the record lacks a date, say which attempt you mean and leave the interval open. If a check was skipped or there is no usable evidence, say what remains untested. If the learner tried and struggled, describe exactly where. An earlier success and a later difficulty can both be true.

Choose the next check to answer the most useful open question. If the learner can explain a method but has only followed worked examples, let them try the familiar task unaided. If they can already do that, change the setting and leave the choice of method to them. To find out what lasted, return after a gap and ask before giving a refresher.

The distinction between immediate performance and lasting learning draws on [Soderstrom and Bjork's review](https://pubmed.ncbi.nlm.nih.gov/25910388/). [Pan and Rickard's meta-analysis](https://pubmed.ncbi.nlm.nih.gov/29733621/) shows that transfer varies with the task. These four questions guide teaching in LearnHarness. They have not been validated as a measurement scale.

## 3. The click — loose facts collapsing into generators

The click comes when several facts that once seemed arbitrary suddenly follow from a few simpler ideas. A learner might have memorized separate rules for filling and draining a tank. Once they see that the change in water stored equals the amount that entered minus the amount that left, they can reason through both cases from the same starting point.

When the goal clicks, ask the learner to use the connection in the next check. That can show understanding today. Whether the connection comes back later is a question for a later attempt.

## 4. Knowledge is structure

Understanding can be represented as a graph, with **propositions as nodes and connections as edges**. The connections between facts can themselves be stated and examined. A learner who forgets a formula may be able to reconstruct it from those connections. The LearnHarness graph records the ideas covered. The learner's work shows which connections they can reconstruct.

## 5. Teach one reasoning step at a time

Start from what the learner can reason from (Section 1). Attach each new fact to that starting point by a single motivated step, small enough for the learner to follow and explain.

This serves two purposes.

- **Make the reasoning visible.** Each step adds one connection that the learner can examine.
- **Catch errors early.** If the connection breaks, locate and repair it before building on it.

## 6. Foundations

Most facts are derived from what is held. But some propositions the lesson needs cannot be derived from anything the learner holds — they need **foundational nodes**: the bottom of the dependency tree. A foundational fact must be accepted *as-is*, which is why foundations should be **unconditionally true** — simple enough to take at face value, with no caveats or hedging.

Foundations can also be **motivated**: a problem, a question, a condition that demands the fact makes acceptance easier. Motivation is not derivation — it eases acceptance without making the fact follow — but it is the same machinery of obviousness: a fact that answers a felt question is easier to hold as self-evident than one that arrives from nowhere.

Derivation and foundation are the two placement moves: derive when the lesson can reach the fact from what is held; place a foundation when it can't. (In the system prompts these are Principle ii and Principle i — the two principles are the practical form of this section.)

## 7. Optimal learning is two independent optimizations

### 7a. Effort allocation — the learner's effort goes into the material

The learner has finite mental effort per session. Optimize its **proportion**, not its amount:

- **Maximize** the fraction going into direct contact with the material — the actual installation of understanding: following steps, answering checks, holding the new facts.
- **Minimize** everything that is not direct installation: logistics. Figuring out what to learn, in what order, from what source. Researching, fact-checking, planning, resource-finding, judging reliability.

The system handles logistics so the learner can spend that effort making sense of the material, retrieving ideas and applying them.

### 7b. The minimal tree — the smallest dependency graph from current to goal

The lesson traverses a dependency structure: facts that require other facts. Optimization: **the minimal tree** — the smallest set of propositions, in the smallest derivation depth, that leads from the current understanding to the goal.

- Nothing the learner already holds is re-taught — the probe prunes those branches.
- Nothing off the path to the goal is taught, however interesting — coverage is not the goal.
- The route is searched in planning, not improvised during teaching. Planning is the highest-leverage work in the session and deserves real thought; the quality of the lesson is decided there.

The plan the learner sees is a **lower-resolution view** of this tree: a structural map of the lesson at a coarse abstraction — not the literal reasoning steps. Plan nodes do not correspond one-to-one to reasoning steps or to turns of teaching. The reasoning step is the fine unit actually traversed in teaching; the plan tree is the landscape it crosses. Both exist, at different resolutions, on purpose.

## 8. Presentation — the clearest possible form of each step

Each reasoning step should be presented in the most optimal way for absorption: the clearest, most articulate form, so the installation of the new understanding is as smooth as possible and each step lands as self-evident.

Presentation mode is chosen **per step**, as a means to clarity — never as a ritual:

- Some steps are best stated explicitly. Unconditional truths, for instance, are often best asserted plainly as facts ("this is true; take it").
- Most connective tissue is better woven into the flow than announced. A derivation that says out loud "now I will establish X, and then connect it to Y" forces the learner to process the *lesson's choreography* instead of the material — logistics the theory says to eliminate. The reasoning should carry itself: smooth prose where the next fact arrives as the obvious consequence of the last.
- The failure mode this corrects is not explicitness but **verbosity**: performing the method (labeled segments, restated structure, meta-narration) instead of doing the work. Every sentence is either installing understanding or it is overhead; overhead must earn its place.

Explicitness is a tool. The measure of a step's presentation is a single question: *does this maximize the learner's absorption?*

## 9. Checks — after every reasoning step

Every reasoning step ends with a check. Read the reasoning behind the answer. A sound explanation with an arithmetic slip calls for a different repair than a correct guess. Use what the learner saw just before the check to judge what they had to supply themselves.

The cadence also shapes the session's rhythm: each check pauses the lesson for the learner's answer, so teaching advances in a rhythm of step → check → repair-or-continue. *(Locked decision, 2026-09-24: one check per reasoning step. If the rhythm proves unpleasant in practice, revisit — but the default is every step.)*

## 10. What this demands of the implementation

Criteria the theory establishes for the system (not the spec — the spec follows the theory):

1. **The prober must produce precise states.** Both knowledge states — held-with-brackets, and a concrete goal — or the minimal tree cannot be drawn. Probing is not a formality; its precision is the ceiling on planning quality.
2. **Planning must be real work.** The minimal tree is searched, not guessed: scope the field, find what the goal actually depends on, prune what's held, choose the route. The plan artifact shown to the learner is the coarse view (Section 7b) — its quality is the visible evidence of the search.
3. **Teaching moves in single steps, checked individually.** One reasoning step at a time, each landing verified (Section 9), each repaired before continuing. Never multi-step lectures followed by one check; never building on an unchecked step.
4. **The plan tree's resolution must not leak into the lesson.** Plan nodes are structural landmarks, not lesson segments. The lesson is not divided into "Node N" chapters — the plan is the map, not the road.
5. **Delivery is efficient by default.** No meta-narration of the method, no labeled segments for their own sake, no restating structure the learner can see. Explicitness only where it serves absorption (Section 8).
6. **The system owns the logistics.** Research, fact-checking, planning, ordering, source-finding — none of it is the learner's problem (Section 7a). The agent does it out-of-band or absorbs it silently; the learner's effort is spent only on the material.
7. **Keep the four dimensions separate over time.** Use the probe to choose where to begin, immediate checks to guide teaching and later attempts to see what the learner can reconstruct and use. [Re-entry](re-entry.md) and [spaced reasoning](spaced-reasoning.md) can provide those opportunities. A scheduled review, a completed lesson or a graph entry alone supplies no evidence of ability.
8. **Summarize progress from available work.** At a lesson wrap-up or on request, give a brief account of each dimension and suggest one useful next check. When [session tools](architecture.md#teaching-and-practice) are available, compare relevant attempts and the help that preceded them. Otherwise state the limits of the current exchange. Preserve the learner's control over when to continue.
