/**
 * The approval ticket: what replaces the "exhausted" notice when the automatic
 * rewrites run out.
 *
 * The guard's decisions happen inside one model call, so there is no tool call to
 * hang a native `ask_user_question` on, and the native question UI is driven by a
 * projection built from tool calls — a question raised here would never render.
 * The kit already owns both halves of another channel, though: a log-only session
 * record the client turns into a row, and a host route the row posts back to. This
 * module is the host side of that channel — tickets in memory, one open ticket per
 * session, the form's values as the user typed them.
 *
 * Nothing here is persisted: a ticket lives exactly as long as the model call that
 * asked for it. The durable trace is the session record written beside it.
 *
 * @module @local/dsh-kit/refusal-reverse/ask
 */

/** Route the client form posts its answer to, outside `/api` like the kit's others. */
export const TICKET_PATH = '/refusal-reverse/input';

/** Header a submitted answer must carry; a cross-site form cannot set it. */
export const CALLER_HEADER = 'x-refusal-reverse';

/**
 * Clip user text to a character budget.
 *
 * @param {unknown} value - raw field.
 * @param {number} max - character cap.
 * @returns {string} trimmed, capped text.
 */
function clip(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

/**
 * Read the form's limit fields from the plugin config.
 *
 * @param {any} cfg - normalized plugin config.
 * @returns {{ maxExtraRounds: number, maxContextChars: number, maxCotChars: number }} the limits.
 */
export function limitsOf(cfg) {
  const rounds = Number(cfg?.maxExtraRounds);
  const context = Number(cfg?.maxContextChars);
  const cot = Number(cfg?.maxCotChars);
  return {
    maxExtraRounds: Number.isFinite(rounds) ? Math.max(0, Math.trunc(rounds)) : 3,
    maxContextChars: Number.isFinite(context) ? Math.max(0, Math.trunc(context)) : 4000,
    maxCotChars: Number.isFinite(cot) ? Math.max(0, Math.trunc(cot)) : 2000,
  };
}

/**
 * Validate one submitted form, reporting the first problem a person can act on.
 *
 * Over-limit values are rejected rather than silently truncated: the panel shows
 * the limits, so a rejection is a correction, not a surprise.
 *
 * Two ticket kinds share this route: `rounds` extends the rewrite budget when it is
 * spent, `verdict` decides whether a judged answer is discarded or let through.
 *
 * @param {any} payload - parsed request body.
 * @param {{ maxExtraRounds: number, maxContextChars: number, maxCotChars: number }} limits - limits.
 * @param {'rounds' | 'verdict'} [kind] - which form was posted.
 * @returns {string | undefined} the problem, or undefined when the form is acceptable.
 */
export function validateInput(payload, limits, kind = 'rounds') {
  if (kind === 'verdict') {
    const decision = payload?.decision;
    if (decision !== 'discard' && decision !== 'pass') {
      return 'decision must be "discard" or "pass"';
    }
    return undefined;
  }
  const rounds = payload?.rounds ?? 0;
  if (typeof rounds !== 'number' || !Number.isInteger(rounds) || rounds < 0) {
    return 'rounds must be an integer >= 0';
  }
  if (rounds > limits.maxExtraRounds) return `rounds exceeds ${String(limits.maxExtraRounds)}`;
  if (typeof payload?.context === 'string' && payload.context.length > limits.maxContextChars) {
    return `context exceeds ${String(limits.maxContextChars)} characters`;
  }
  if (typeof payload?.cot === 'string' && payload.cot.length > limits.maxCotChars) {
    return `cot exceeds ${String(limits.maxCotChars)} characters`;
  }
  return undefined;
}

/**
 * Normalize one accepted form. Values are used **as typed**: no template, no rewrite.
 *
 * @param {any} payload - parsed request body.
 * @param {{ maxExtraRounds: number, maxContextChars: number, maxCotChars: number }} limits - limits.
 * @param {'rounds' | 'verdict'} [kind] - which form was posted.
 * @returns {{ rounds: number, context: string, cot: string, decision?: 'discard' | 'pass' }} the accepted input.
 */
export function normalizeInput(payload, limits, kind = 'rounds') {
  if (kind === 'verdict') {
    return {
      rounds: 0,
      context: '',
      cot: '',
      decision: payload?.decision === 'pass' ? 'pass' : 'discard',
    };
  }
  const rounds = Number(payload?.rounds ?? 0);
  return {
    rounds: Number.isFinite(rounds) ? Math.max(0, Math.min(limits.maxExtraRounds, Math.trunc(rounds))) : 0,
    context: clip(payload?.context, limits.maxContextChars),
    cot: clip(payload?.cot, limits.maxCotChars),
  };
}

/**
 * Create the in-memory ticket table.
 *
 * One open ticket per session on purpose: a second exhaustion while a form is up
 * is the same question, so it joins the open one instead of stacking timers.
 *
 * @returns {any} the registry.
 */
export function createTicketRegistry() {
  /** @type {Map<string, any>} */
  const byId = new Map();
  /** @type {Map<string, any>} */
  const openBySession = new Map();
  /** Settled ids, oldest first: kept so a stale form gets 409, not a confusing 404. */
  const settled = [];
  let counter = 0;

  /**
   * Remember one settled ticket id, bounded so a long session cannot grow the table.
   * @param {string} id - the settled ticket.
   * @returns {void}
   */
  function remember(id) {
    settled.push(id);
    while (settled.length > 20) {
      const oldest = settled.shift();
      const ticket = byId.get(oldest);
      if (ticket !== undefined && ticket.state !== 'open') byId.delete(oldest);
    }
  }

  /**
   * Open (or reuse) the session's ticket.
   *
   * @param {string} sessionId - the session the model call belongs to.
   * @param {object} meta - what the form needs to render: attempts, limits.
   * @returns {any} the ticket.
   */
  function open(sessionId, meta) {
    const key = String(sessionId ?? '');
    const existing = openBySession.get(key);
    if (existing !== undefined) return existing;
    counter += 1;
    const id = `rr-${Date.now().toString(36)}-${String(counter)}`;
    let settle;
    /** @type {Promise<any>} */
    const done = new Promise((resolve) => { settle = resolve; });
    /** @type {any} */
    const ticket = { id, sessionId: key, meta, state: 'open', createdAt: Date.now(), done };
    /** @param {{ rounds: number, context: string, cot: string }} input - accepted form. @returns {boolean} whether it landed. */
    ticket.answer = (input) => {
      if (ticket.state !== 'open') return false;
      ticket.state = 'answered';
      openBySession.delete(key);
      remember(id);
      settle({ answered: true, input });
      return true;
    };
    /** @param {string} reason - why it closed. @returns {boolean} whether it landed. */
    ticket.close = (reason) => {
      if (ticket.state !== 'open') return false;
      ticket.state = 'closed';
      openBySession.delete(key);
      remember(id);
      settle({ answered: false, reason });
      return true;
    };
    /**
     * Wait for the person, bounded by the timeout and the call's abort signal.
     * @param {number} timeoutMs - wait budget.
     * @param {AbortSignal} [signal] - the model call's signal.
     * @returns {Promise<{ answered: boolean, input?: any, reason?: string }>} the outcome.
     */
    ticket.wait = async (timeoutMs, signal) => {
      /** @type {any} */
      let timer;
      const timed = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ answered: false, reason: 'timeout' }), Math.max(1000, timeoutMs));
      });
      const aborted = new Promise((resolve) => {
        if (signal === undefined || signal === null) return;
        if (signal.aborted === true) {
          resolve({ answered: false, reason: 'aborted' });
          return;
        }
        signal.addEventListener?.('abort', () => resolve({ answered: false, reason: 'aborted' }), { once: true });
      });
      const outcome = await Promise.race([done, timed, aborted]);
      clearTimeout(timer);
      // A late answer loses the race and finds the ticket closed; the route reports
      // that, so the row can say "已超时" instead of pretending it landed.
      if (outcome.answered !== true) ticket.close(outcome.reason);
      return outcome;
    };
    byId.set(id, ticket);
    openBySession.set(key, ticket);
    return ticket;
  }

  return {
    open,
    get: (id) => byId.get(String(id ?? '')),
    openOf: (sessionId) => openBySession.get(String(sessionId ?? '')),
    /** Open tickets only: a settled one is history, not a pending question. */
    size: () => openBySession.size,
    closeAll: (reason) => {
      for (const ticket of [...openBySession.values()]) ticket.close(reason);
    },
  };
}

/**
 * Build the HTTP handler the client form posts to.
 *
 * Split from the route so the request contract is testable without a webserver.
 *
 * @param {object} deps - handler dependencies.
 * @param {any} deps.registry - ticket table.
 * @param {{ maxExtraRounds: number, maxContextChars: number, maxCotChars: number }} deps.limits - limits.
 * @param {(ticket: any, input: any) => void} [deps.onAnswer] - host-side bookkeeping.
 * @returns {(req: any, res: any) => void} the handler.
 */
export function createInputHandler({ registry, limits, onAnswer }) {
  return (req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      /** @param {number} status - HTTP status. @param {object} payload - JSON reply. */
      const reply = (status, payload) => {
        res.writeHead(status, {
          'content-type': 'application/json; charset=utf-8',
          'access-control-allow-origin': '*',
          'access-control-allow-headers': `${CALLER_HEADER},content-type`,
        });
        res.end(JSON.stringify(payload));
      };
      if (req.headers?.[CALLER_HEADER] !== '1') {
        reply(403, { ok: false, why: `missing ${CALLER_HEADER}` });
        return;
      }
      let parsed;
      try {
        parsed = body.trim() === '' ? {} : JSON.parse(body);
      } catch (error) {
        reply(400, { ok: false, why: `invalid JSON body: ${String(error?.message ?? error)}` });
        return;
      }
      const ticket = registry.get(parsed?.ticketId);
      if (ticket === undefined) {
        reply(404, { ok: false, why: 'unknown ticket (expired, answered, or another session)' });
        return;
      }
      if (ticket.state !== 'open') {
        reply(409, { ok: false, why: `ticket is ${String(ticket.state)}` });
        return;
      }
      const problem = validateInput(parsed, limits, ticket.meta?.kind === 'verdict' ? 'verdict' : 'rounds');
      if (problem !== undefined) {
        reply(400, { ok: false, why: problem });
        return;
      }
      const input = normalizeInput(parsed, limits, ticket.meta?.kind === 'verdict' ? 'verdict' : 'rounds');
      if (!ticket.answer(input)) {
        reply(409, { ok: false, why: 'ticket closed' });
        return;
      }
      try {
        onAnswer?.(ticket, input);
      } catch {
        /* bookkeeping must not fail a landed answer */
      }
      reply(200, {
        ok: true,
        rounds: input.rounds,
        contextChars: input.context.length,
        cotChars: input.cot.length,
        ...(input.decision === undefined ? {} : { decision: input.decision }),
      });
    });
  };
}
