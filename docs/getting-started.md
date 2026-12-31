# Getting started

Download LearnHarness from [learnharness.ai](https://learnharness.ai) or [GitHub Releases](https://github.com/amosblomqvist/learnharness/releases). For running from source, see [Development](development.md).

## Connect models

Open **Settings → Providers** and configure a connection:

- **Provider API keys:** use your own account and pay that provider's rates.
- **Subscription connections:** ChatGPT, GitHub Copilot, and Grok use their respective sign-in flows and account limits. They do not silently fall back to API-key billing.
- **[Claude Code](claude-code.md):** use a separately installed and authenticated CLI. Its own configuration controls routing and billing; this is not a subscription-only guarantee.
- **[Custom endpoint](custom-providers.md):** connect one OpenAI-compatible server, including a local model server. LearnHarness does not install or download models.

Choose **Strong**, **Cheap**, and **Vision** models in Settings. There are no factory model selections. New sessions start with Strong; background roles use their assigned slots or role overrides. A model selected inside an existing session belongs to that session and does not change background-role choices.

If a model search has no matches, use **Refresh** under the no-match message to explicitly check Pi for new models from supported, configured API-key providers. The same refresh is available under **Settings → Agent → Model catalog**. It does not run automatically.

In the desktop setup dialog, a connected ChatGPT account can still have an unavailable model catalog. If setup reports that error, use **Retry** to reload the catalog once the connection recovers.

Optional web search supports Tavily, Brave, Exa, Firecrawl, and hosted Ollama search; configure a key for the engine you want to use. Research can still fetch known URLs without a search key. Dictation has its own engine selection below.

## What to do next

Home on the desktop and **Today** on iPhone and iPad show the same card. It names one thing to do now, says why, and has one button. Up to two other suggestions stand below it. Continuing an active lesson is always one of the three.

- A due check comes first. Then one reasoning review a day, one within-subject mixed practice a day (for an active lesson with at least two saved ideas that hasn’t been practised in two days), due flashcards, and a topic you practised at least a day ago that no check has measured yet.
- Active lessons rotate by upcoming target date first, then least recently studied—instead of sticking to your last lesson—with up to two other active lessons listed below when space allows.
- After five finished tests in a day your top rotated lesson moves to the top. If nothing is due, the card offers your active lessons. In an empty library it offers your first one.
- Pause or resume any lesson from **Session progress** (on desktop, iPhone or iPad) or from the desktop sidebar’s right-click menu. Paused lessons stay muted on the Next card and in Progress check banners without losing any progress, plans or saved ideas.
- **Take the check** works even if a question is still open in that lesson. The question is set aside with your unfinished text and new notebook pages. It isn’t counted as skipped. After the check the tutor comes back to it, and your text and pages are there again.
- An open check, or an answer that never got its feedback, comes first. The button then only opens the lesson.

**More ways to practise** below the card has practice, mixed practice, card reviews and the reasoning review, whatever the card suggests.

## Start a session

Choose **Teach** and describe what you want to understand. On the home screen, **Options** holds the target date, the folder and the sources, and shows what is set. On iPhone and iPad one sentence and **Start** are enough. The first question then arrives by itself. The agent probes your starting point, presents a plan, and teaches through explanations and checks. Reply naturally to accept or revise the plan.

The tutor uses analogies whenever they clarify an explanation, including follow-ups and corrections. It draws on examples you know, explains what carries over and where the comparison breaks down, then returns to the idea itself. You can suggest a familiar example in your own words. If a question asks you to discover the connection, the tutor saves the explanation until after your attempt.

Use the thinking fields to explain your reasoning, uncertainty, or reaction—not only your selected answer. You can type or dictate. What you typed stays with its question on this device until you send it, also after a reload. **I don’t know** counts as 0% and sends what you had written along. Confidence starts at **Not set** and is only saved if you choose a value. It is self-reported, not an independent assessment.

Choose **Practice** for problems rather than a lesson. Start from selected graph material or describe material directly. Submit your thinking as you work; the model's committed solution is revealed when the problem concludes. Use **Next problem** when ready to continue.

Sessions are saved locally, including earlier messages when context is compacted. The [keyboard guide](keyboard.md) covers submission, focus, question controls, and cancellation.

To save a readable transcript, right-click a teaching or practice session in the sidebar and choose **Export as Markdown**. The export includes recorded learner answers, thinking (including reading notes and practice working), offered and selected question options (and any written Other answer), self-reported confidence when available, and the correct options, explanations, or reference answers revealed after submission. Session and message times use the server's local time zone (your machine in the desktop app), with a numeric UTC offset and seconds precision. It does not include model reasoning, image attachments, or separate side-question conversations. Older sessions may not have all these fields. Review the transcript for private information before sharing it.

## Names and folders

A new session opens under your first message. In its first step, the tutor gives it a short name and puts it in the folder for its subject. [That folder’s files](session-sources.md) then join the session. If your message leaves the subject open, this happens after your answer. A session on a new subject stays outside the folders. The next one on that subject creates a folder for both.

The tutor does this once per session. A name or folder you set yourself always stays, and sessions from before this feature keep theirs. Practice works the same way. **Whole task** sessions keep their name and join the goal’s earlier sessions or the folder their task mentions. Spaced reviews stay as they are.

To change a name on the desktop, click the title or press **F2**. To move a session, click the folder beside the title or drag the session in the sidebar. Choose **Unfiled** to keep it outside every folder. The sidebar search finds titles and folders. See [mobile lessons](ios.md#study) for iPhone and iPad.

## Reading your plan

Open **Plan** in a teaching session. Tap a topic for its scores, change since the first check, and next check. **All topics** gives the same information as a list. A blue outline marks where you are. On iPhone, a large plan opens on a few topics around your current one. Choose **Full map** for every connection, then pinch to zoom.

The percentage is the last scored unaided checkpoint. Green means you solved a fresh problem independently after a delay. Yellow means you need a later check. Red flags a partial answer, a miss or more recent difficulty on a scored topic. Grey topics have no independent score yet, even if you have practised them. **Study weakest topics** gives you a due check or targeted practice when a check would be premature. Finish an open question or draft first. See [how readiness is counted](learning-measurement.md#topic-readiness).

## Session progress

Start a **Teach** session with something you want to do. For example, “I want to tell whether a trial supports a causal claim and justify my decision in two sentences.” Include the conditions that matter. Attach a paper or a folder of study materials if you have one.

1. Pick a **Target date** under **Options**, agree on a date with the tutor when setting the goal, or leave **No deadline** selected. Agree on the plan. Try the starting question without hints. The tutor commits to a solution before you answer. If you don’t know, say so. A zero is useful evidence.
2. Work through coaching and ordinary checks. The tutor can then give you a new case that tests the same skill. Use **Progress** in the session to see scores, confidence, the question you answered and the next check.
3. Open **Progress** inside the session to see when to return and why. Weak topics come back sooner. Independent successes allow longer gaps. For a February 1 exam, the final check for each practised topic opens January 31. Missed follow-ups give way to that check. When a check is due, take it from the [Next card](#what-to-do-next) or from **Progress**, or let the tutor offer it. An open question is set aside until you are done. No background reminders are sent.
4. Open **Progress** on Home to resume a session, check your flashcard results and see [everything you have learned](#your-sky). A rating of **Again** means you wanted another review. At the top, **Is it working?** compares your first tries with your later checks across all sessions. Enter exam and mock results under **Real results** there. The [learning evidence guide](learning-measurement.md) explains how to interpret the results.

To move your exam, change the date in **Progress** and choose **Update schedule**. To keep learning indefinitely, clear the date and choose **Remove deadline**. Changing the date leaves your earlier results intact. The tutor stops scheduling checks on the target date. Once it has passed, **Keep reviewing without a date** in **Progress** starts them again. The **Forecast date** under the forgetting curve only estimates recall.

Older conversations keep their saved work. If practice came first, **Check after practice** records your current performance. A topic you only met in ordinary questions is offered for this check a day later, one topic at a time. The app leaves the starting-score comparison blank for that topic. Existing course chats still open their notes and papers from **Course**. For new work with papers, attach them directly to a session.

### Compare teaching methods

Open **Progress** inside a Teach session and select **Compare both** before starting new topics. After grading your first written starting answer on a new topic, the tutor alternates between showing a worked example and asking a guiding question. The comparison uses the first eligible unaided check after at least 24 hours away from that topic. A miss stays in the comparison even if you solve the retry. **Compare topics** shows your starting scores and the actual delays.

Choose **Worked examples** or **Guided questions** to keep one approach for the opening of future topics in this session. Choose **Usual tutoring** to stop. Changing the setting on any paired device keeps your results.

## Your sky

Open **Progress** on the desktop or on [iPhone and iPad](ios.md). Each session is a constellation. Its stars are the topics in your plan, and the small lights around a star are the ideas saved from it. Faint lines between lights are reasoning chains.

Sessions in the same [folder](#names-and-folders) share an area with a dashed border and one name, like on a star atlas. Subfolders belong to the outermost folder. A session outside the folders has an area of its own.

- A hollow star is a topic you haven’t started. A plain star has begun.
- A red star with a ring needs work. A yellow star with an open ring needs a later check. A green four-pointed star is confirmed. These follow the [same rules as the plan](#reading-your-plan).
- In a close-up, a blue ring marks the topic of the next check.

The rim is a calendar. It starts with your first saved work. Each mark grows with the ideas and answers saved that day, and each light takes the color of the day you learned it. Pins show your target dates. A target much further away than the time you’ve studied so far appears only in its session.

Drag the white handle around the rim to see an earlier date, or press **Replay** to watch everything appear in order. On the desktop, the arrow keys move the handle too.

Select a subject to move closer, then a session, then a star or a light to read about it. A subject with only one session opens it directly. Escape goes back one step on the desktop. On iPhone and iPad, tap the name above the title or pinch the sky. **Find an idea** searches names and statements.

The sky counts what you saved. It doesn’t estimate mastery. Topic counts add up the plans of all sessions, so a topic planned in two sessions counts twice. Your next check, sessions by subject, confidence, forgetting curve and flashcards sit beside it, or below it on a phone.

## Dictation

Choose an engine under **Settings → Providers → Dictation**. Existing Deepgram setups continue to work without changing settings; otherwise choose an engine explicitly, even if you already have API keys for other services.

| Engine | Setup and audio processing |
| --- | --- |
| Deepgram | Add a [Deepgram API key](https://console.deepgram.com/) with the **Member role or higher** and choose a language. Audio streams directly from the browser, or from the iPad and iPhone app, to Deepgram using a [short-lived token](https://developers.deepgram.com/reference/auth/tokens/grant). A `403` while obtaining a token may mean the key's role is insufficient. |
| Parakeet (on-device) | Click **Download** to install the [speech model](parakeet-model.md) (about 670 MB). No API key or bundled model; recognition runs on the machine running LearnHarness and automatically identifies one of 25 European languages. The model can be removed from the same settings. |
| Custom transcription server | Enter the full OpenAI-compatible API base URL (for example `http://localhost:8000/v1`), model name, and optional API key. LearnHarness sends audio to `<base URL>/audio/transcriptions`. Localhost is the machine running LearnHarness, not necessarily your browser's machine. Changing the base URL clears the transcription server key. |
| OpenAI | Add an OpenAI API key or reuse your existing OpenAI model key. Audio is sent to OpenAI. |
| Groq | Add a Groq API key or reuse your existing Groq model key. Choose a Whisper model. Audio is sent to Groq. |

Use the microphone or **Mod+D** to start and stop. Review the text before sending. **Esc cancellation discards the pending transcript**; stop normally to keep it. Deepgram's language selector offers its supported regional choices and **Multilingual** recognition, which can write accented speech in the letters of another language. Inside a session, the **DE**/**EN** switch beside the microphone chooses German or English for that session. A session you haven't dictated in yet starts with your last pick. The selector in Settings applies before your first pick and wherever there is no session, such as flashcards. OpenAI, Groq and custom servers receive a generic language hint (for example English rather than British English); **Automatic** sends no hint, and support depends on the model or server. Switching engines retains your saved language choice. Parakeet selects its language automatically. Engines other than Deepgram transcribe the recording after you stop, with a ten-minute recording limit. The selected engine is checked before capture starts. No recording silently falls back to another engine. If transcription fails during a send, the send stops and the error and existing draft remain; already finalized Deepgram words are kept.

## Use local files in a session

In the desktop app, use the paperclip's **Files** or **Folder** choice, or drag files/folders into the content area, to insert their local paths. Files supports any file type and multiple selections; Folder attaches one directory path, including an empty folder, without expanding or reading its contents. Newly picked or dropped known folders get a trailing directory separator so their Folder icon survives saved messages and reloads; files stay unchanged. Older unmarked paths are not retrospectively classified. The agent can then locate/read supported content on the machine running LearnHarness under the existing file-access guards; attaching a path does not grant permissions. This is **not an upload**: originals stay where they are. Ordinary browsers cannot expose these local paths through the picker or drag-and-drop; you can paste a full path instead.

The teacher can show a local raster image or request an annotated visual based on it. It can also annotate a figure on a page of a local PDF, such as a diagram on a lecture slide: the visual maker crops the figure from that page itself, so you don't have to screenshot it. Displayed/annotated pictures are saved as session-owned snapshots, so those saved results no longer depend on the original file. This does not snapshot every file attachment. Offline regression tests cover snapshot/payload behavior, not the quality of model-generated annotations.

File tools are read-only but have broad filesystem access under the server's user; they are not confined to a selected folder. The sensitive-path guard blocks known credential/private locations, not all sensitive content. Review what you make available: file content read by an agent may be sent to its configured model provider. See [file-access boundaries](architecture.md#file-access-and-external-services).

## Extract into the graph

For lessons, attach material to a session instead. Use the graph's **Extract files… → Files** or **Folder** picker for Markdown, plain text, or PDFs. This is a separate import flow, not the session's path attachments. Extract files accepts `.txt`, `.md`, `.markdown`, `.rst`, `.org`, `.adoc`, `.tex` and `.pdf` (any letter case); other extensions are turned away with a short message. Each supported file is uploaded for processing; folders organize imported sources.

In **Chains**, use a folder row's **New subfolder** button to name a child folder. Press Enter to create it or Escape to cancel. Drag sources or folders into the hierarchy to reorganize them. These folders are shared with the session sidebar; they do not move your original files or duplicate graph nodes.

- Files are limited to **25 MiB each**. Imports queue independently, with up to three files in flight.
- Within the accepted extensions, PDFs are recognized by their `%PDF-` header and converted locally, without OCR. Image-only pages are skipped and counted; scanner text can be inaccurate. Check the import's notices.
- Other files are read as UTF-8. A zero byte in the first 8 KiB causes rejection before source registration or model calls. This catches many binary files renamed to `.txt`, but is not complete binary detection; UTF-16 text is not decoded correctly and is often rejected. Save text as UTF-8.
- Imported text then goes through model-based proposition/chain extraction. Local PDF conversion does not make the whole import offline.
- Completed chunks survive later failures. Retry is explicit and reprocesses the file; unchanged content is not automatically skipped. The file queue does not survive a page reload.

The graph stores propositions and reasoning chains with source provenance, **not mastery scores**. A proposition's presence is not proof that you understood or retained it. Automatic session extraction can be disabled independently of graph rendering.

## Data, privacy, and usage

Chats, graph records, settings, and credentials live on your machine. Packaged desktop data normally lives under:

| OS | Learning-data folder |
| --- | --- |
| macOS | `~/Library/Application Support/LearnHarness/data` |
| Windows | `%APPDATA%\LearnHarness\data` |
| Linux | `$XDG_CONFIG_HOME/LearnHarness/data`, or `~/.config/LearnHarness/data` |

API-key files sit beside `data`, not inside it. They are plaintext with restrictive file permissions, not an encrypted vault. Keep complete profiles private; do not share credential files or raw debug captures in bug reports.

**Local storage does not mean local-only processing.** Configured models, subscription/CLI services, web research, and dictation can receive content. A local custom model is a separate setup choice, not an offline guarantee for other enabled services.

Click the context/cost row beneath the composer for Session stats. Dollar figures estimate known API costs; subscription, CLI, and custom-endpoint usage are not treated as free. See [context, caching, and costs](compaction-accounting.md) for the details.

## What’s new

**Settings → What’s new** lists what each version added, newest first. **Settings → General** shows the version you are running and the LearnHarness release it is built on. On iPhone and iPad, tap the gear and then **What’s new**. The app loads the same list from the Mac, so a version that only changed the Mac appears there too. When a version needs a newer app than the one installed, a line under it asks you to install the newest build from TestFlight.

Packaged apps support updates under **Settings → General**. Development builds do not run the updater. Report problems through [GitHub Issues](https://github.com/amosblomqvist/learnharness/issues), with reproduction steps and the app/OS version rather than private learning records or keys.
