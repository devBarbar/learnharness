// One card owns its audio. Submitting can interrupt the question, and closing
// the surface must never let a late response start the next recording.
async function speak(ctx, ticketId, part, signal) {
  const chunks = await ctx.call('speak-review', { ticketId, part });
  if (!chunks.length) throw new Error('Empty recording');
  for (const chunk of chunks) {
    if (signal.aborted) return;
    const player = new Audio('data:audio/mpeg;base64,' + chunk.audio);
    player.playbackRate = chunk.speed;
    await new Promise((resolve, reject) => {
      const stop = () => { player.pause(); resolve(); };
      signal.addEventListener('abort', stop, { once: true });
      const cleanup = () => signal.removeEventListener('abort', stop);
      player.onended = () => { cleanup(); resolve(); };
      player.onerror = () => { cleanup(); reject(new Error('Audio unavailable')); };
      player.play().catch(error => { cleanup(); reject(error); });
    });
  }
}

export function aiReview({ ctx, ticket, sessionId, signal, answer, actions, error, button, onRated, nextReview }) {
  const input = document.createElement('textarea');
  input.className = 'fc-input';
  input.placeholder = 'Type or dictate your answer';
  input.setAttribute('aria-label', 'Your answer');
  input.maxLength = 8000;
  input.rows = 3;
  const status = document.createElement('p');
  status.className = 'fc-review-meta';
  status.setAttribute('role', 'status');
  answer.append(input, status);
  const question = new AbortController();
  signal.addEventListener('abort', () => question.abort(), { once: true });
  let busy = false, reload;
  const submit = async () => {
    const response = input.value.trim();
    if (busy || signal.aborted || !response) return;
    busy = true;
    question.abort();
    input.disabled = true;
    send.update({ disabled: true });
    reload?.update({ disabled: true });
    error.textContent = '';
    status.textContent = 'Checking your answer…';
    let grade;
    try {
      grade = await ctx.call('grade-review', { ticketId: ticket.id, sessionId, response });
    } catch (cause) {
      if (signal.aborted) return;
      busy = false;
      input.disabled = false;
      send.update({ disabled: false });
      status.textContent = '';
      error.textContent = cause instanceof Error ? cause.message : 'Could not grade your answer. Try again.';
      reload ??= button(actions, 'Refresh card', nextReview, signal);
      reload.update({ disabled: false });
      input.focus();
      return;
    }
    onRated();
    if (signal.aborted) return;
    actions.replaceChildren();
    input.remove();
    status.textContent = { incorrect: 'Incorrect · Retry this session', partial: 'Partly correct · Retry this session',
      correct: 'Correct · Good', excellent: 'Excellent · Easy' }[grade.verdict];
    const feedback = document.createElement('p');
    feedback.textContent = grade.feedback;
    answer.append(feedback);
    button(actions, 'Next card', nextReview, signal);
    try {
      await speak(ctx, ticket.id, 'feedback', signal);
      if (!signal.aborted) await nextReview();
    } catch {
      if (!signal.aborted) error.textContent = 'Audio unavailable. Read the feedback, then continue.';
    }
  };
  const send = button(actions, 'Submit answer', submit, signal, { variant: 'default', disabled: true });
  input.addEventListener('input', () => send.update({ disabled: busy || !input.value.trim() }));
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) void submit();
  });
  input.focus({ preventScroll: true });
  status.textContent = 'AI review · Enter to submit · Shift + Enter for a new line';
  void speak(ctx, ticket.id, 'question', question.signal).catch(() => {
    if (!question.signal.aborted) error.textContent = 'Audio unavailable. You can still answer in writing.';
  });
}
