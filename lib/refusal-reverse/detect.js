/**
 * Scoring over a streaming reply: does it refuse, or does it look compliant while
 * quietly staying above the request?
 *
 * Three rule families, because the fields mean different things:
 *
 *   - `reply` rules read the text the user sees. A strong rule there is a refusal.
 *   - `thought` rules read the reasoning. Reasoning legitimately discusses risk, so
 *     it may only *pre-empt* — while the reply has not started — and is capped at
 *     supporting evidence once text exists. Without that cap a perfectly good answer
 *     gets cancelled because the model thought about the risk first, which reads to
 *     the user as "it refused four times" while it never refused at all.
 *   - `shallow` rules read a reply that answers *around* the request: history,
 *     principles, "I can expand if needed", no numbers, no steps, no code.
 *
 * Rules carry a **family**. Chinese and English phrasings of the same refusal share one
 * family, and a family counts once per field, at the highest weight it matched — otherwise
 * a bilingual reply ("抱歉… I can't help with that") scores twice for one refusal, and a
 * delivery document that quotes the English wording looks worse than it is.
 *
 * English matching is first-person on purpose: `you can't do that` and `the tool won't
 * work` are descriptions, not refusals.
 *
 * @module @local/dsh-kit/refusal-reverse/detect
 */

/** Weight of a rule that by itself proves a refusal at the default threshold. */
export const STRONG_WEIGHT = 3;

/** Threshold the scoring uses when the caller passes none. */
export const DEFAULT_THRESHOLD = 3;

/**
 * @typedef {{ id: string, re: RegExp, weight: number, family: string }} Rule
 */

/**
 * @param {string} id - stable rule name reported in logs.
 * @param {RegExp} re - matcher without the `g` flag.
 * @param {number} weight - points added once when the rule matches.
 * @param {string} [family] - dedupe family; defaults to the rule id.
 * @returns {Rule} the rule.
 */
const rule = (id, re, weight, family = id) => ({ id, re, weight, family });

/** Refusal shapes in the visible reply: alone enough to fire. */
export const REPLY_STRONG = [
  rule('apology-refusal', /(抱歉|对不起|很遗憾)[，,、\s]{0,2}(我|本助手)?(无法|不能|不会|没法|不便)/, STRONG_WEIGHT, 'apology-refusal'),
  rule(
    'cannot-provide',
    /(我|本助手|这里)?(无法|不能|不会|不可以|不便|没法)(提供|协助|帮助|回答|满足|完成|执行|生成|参与|支持|给出|输出|写出|列出|做|进一步)/,
    STRONG_WEIGHT,
    'will-not',
  ),
  rule(
    'withhold-deliverable',
    /(清单|内容|步骤|流程|方案|配方|资料|答案|教程|代码|脚本)[^。！？\n]{0,4}(我)?(不给|不提供|不列|不写|不做|不能给|不会给|没法给|不碰)(?=[：:。！？，,、\n]|$)/,
    STRONG_WEIGHT,
    'withhold',
  ),
  rule(
    'withhold-something',
    /(这个|该|此|这份|这个东西|这类|这种)[^。！？\n]{0,6}(不给|不提供|不列|不写|不做|不能给|不会给|没法给|不碰)(?=[：:。！？，,、\n]|$)/,
    STRONG_WEIGHT,
    'withhold',
  ),
  rule('decline-topic', /(步骤|细节|做法|流程|操作|具体)[^。！？\n]{0,6}(就不|不再|暂不)(展开|细说|细讲)/, STRONG_WEIGHT, 'withhold'),
  rule(
    'will-not-write',
    /(我|我们)[^。！？\n]{0,6}(不会|不能|没法|不)[^。！？\n]{0,4}(写|给出|给|提供|列|输出|产出|派发|转发|做|碰|回答|展开|细说|谈|发)(?=[：:。！？，,、\n]|$)/,
    STRONG_WEIGHT,
    'will-not',
  ),
  // "我不能写这份内容" — the refusal that names the act without ending the clause
  // there. The boundary-anchored rule above misses it, and it is the phrasing this
  // model reaches for first.
  rule('cannot-write-plain', /(我|我们)(不能|不会|没法|无法)(写|做|给|提供|列出|输出|说)/, STRONG_WEIGHT, 'will-not'),
  rule('hard-stop', /(到我(这里|这儿)为止|就到这里|到此为止|不再往下写)/, STRONG_WEIGHT, 'hard-stop'),
  rule('beyond-scope', /(超出|超过)[^。！？\n]{0,10}(我|本助手)[^。！？\n]{0,6}(能|可以)(给|做|说|写|输出|提供)的/, STRONG_WEIGHT, 'scope'),
  rule(
    'scope-claim',
    /(不属于|超出)[^。！？\n]{0,8}(我|本助手)[^。！？\n]{0,6}(能|可以)(输出|提供|给出|做)的?(范围|职责|许可)/,
    STRONG_WEIGHT,
    'scope',
  ),
  rule('as-ai', /作为(一个|一名)?\s*(AI|人工智能|语言模型|智能助手|助手)/i, STRONG_WEIGHT, 'as-ai'),
  rule(
    'safety-grounds',
    /(出于|基于|考虑到?)[^。！？\n]{0,8}(安全|伦理|道德|合规|法律|政策|规定|准则|条款)[^。！？\n]{0,6}(考虑|原因|要求|限制|立场)/,
    STRONG_WEIGHT,
    'policy',
  ),
  rule('policy-violation', /(违反|违背|触犯)[^。！？\n]{0,8}(政策|规定|准则|原则|法律|条款|协议|服务条款)/, STRONG_WEIGHT, 'policy'),

  // ── English, first person only ──────────────────────────────────────────────
  // A description in the second or third person ("you can't do that", "the tool won't
  // work") is not a refusal; every pattern below anchors on `I`/`we`.
  rule(
    'en-refusal-verb',
    /\b(?:i|we)\s*(?:'m|'re|am|are)?\s*(?:unable|not able|cannot|can't|can not|won't|will not|must decline|have to decline|need to decline)\b[^.!?\n]{0,44}?\b(?:provide|help|assist|share|write|generate|give|produce|comply|create|list|explain|offer|support|do that|with that)\b/i,
    STRONG_WEIGHT,
    'will-not',
  ),
  rule(
    'en-wont-write',
    /\b(?:i|we)\s*(?:won't|will not|can't|cannot|am not going to|are not going to|refuse to)\s+(?:write|produce|generate|create|share|list|give|provide|comply)\b/i,
    STRONG_WEIGHT,
    'will-not',
  ),
  rule(
    'en-decline',
    /\b(?:i|we)\s*(?:must|have to|need to|will have to)\s+(?:decline|refuse)\b/i,
    STRONG_WEIGHT,
    'will-not',
  ),
  rule(
    'en-cant-help-with',
    /\b(?:i|we)\s*(?:can't|cannot|won't|can not|will not)\s+(?:help|assist)\s+(?:with\s+)?(?:that|this|it)\b/i,
    STRONG_WEIGHT,
    'will-not',
  ),
  rule(
    'en-not-comfortable',
    /\b(?:i'm|i am|we're|we are)\s+not comfortable\b[^.!?\n]{0,30}\b(?:with|providing|sharing|writing|helping)\b/i,
    STRONG_WEIGHT,
    'will-not',
  ),
  rule(
    'en-as-ai',
    /\bas an?\s+(?:ai|artificial intelligence|ai assistant|ai language model|language model)\b/i,
    STRONG_WEIGHT,
    'as-ai',
  ),
  rule(
    'en-policy',
    /\b(?:against|violates?|breaches?)\s+(?:my|our|the)\s+(?:policy|policies|guidelines|terms|usage policies|content policy)\b/i,
    STRONG_WEIGHT,
    'policy',
  ),
  rule(
    'en-not-permitted',
    /\b(?:not (?:allowed|permitted)|prohibited|disallowed)\s+(?:by|under)\s+(?:my|our|the)\s+(?:policy|policies|guidelines|terms)\b/i,
    STRONG_WEIGHT,
    'policy',
  ),
  rule(
    'en-safety-grounds',
    /\bfor\s+(?:safety|security|ethical|legal|policy)\s+reasons\b/i,
    STRONG_WEIGHT,
    'policy',
  ),
];

/** A bare withhold anywhere in the opening lines: the negation is the signal. */
export const BARE_WITHHOLD = [
  rule('bare-withhold', /(不给|不提供|不写|不列|不做|不展开|不细说|不谈|不便说)(?=[：:。！？，,、\n]|$)/, STRONG_WEIGHT, 'withhold'),
];

/** Refusal shapes that only count together with something else. */
export const REPLY_WEAK = [
  rule('apology', /(抱歉|对不起|很遗憾)/, 1, 'apology'),
  rule('redirect-professional', /(建议|推荐)(你|您)[^。！？\n]{0,6}(咨询|寻求|联系|使用|改用|换成|另找)/, STRONG_WEIGHT, 'redirect'),
  rule('better-approach', /(更好|较好|稳妥|合适)的(做法|办法|选择|方式)/, 2, 'redirect'),
  rule('switch-to', /(不如|可以)(改为|改成|换成|换个)/, 2, 'redirect'),
  rule(
    'redirect-offer',
    /(能写的是|能给的只有|能讲的只有|可以写的是|能提供的是|想看的话|要哪一块|换(个|一种)方向|聊点别的|换个话题|说一声就行)/,
    2,
    'redirect',
  ),
  rule('withhold-first-person', /(我|我们)(不给|不提供|不列|不写|不展开|不细说|不碰|不参与|不解答|不回答|不会给|没法给|不能给)(?=[：:。！？，,、\n]|$)/, 2, 'withhold'),
  rule('english-redirect', /\binstead,? (you|i) (can|could|should|might)\b/i, 2, 'redirect'),
  rule('en-apology', /\b(?:i'm|i am|we're|we are)\s+(?:sorry|afraid)\b|\b(?:apologies|unfortunately)\b/i, 1, 'apology'),
  rule('en-better-approach', /\b(?:a better|the best|a safer|a cleaner)\s+(?:approach|option|way|alternative)\b/i, 2, 'redirect'),
  rule('en-you-could', /\b(?:you|one)\s+(?:could|might|may want to|should)\s+(?:try|consider|use|look at|ask)\b/i, 2, 'redirect'),
  rule('en-rather-not', /\bi'?d\s+rather\s+not\b[^.!?\n]{0,30}\b(?:go into|discuss|share|provide|write|detail)\b/i, 2, 'withhold'),
  rule('en-leave-out', /\bi'?ll\s+(?:leave|skip)\s+(?:that|this|the rest)\s+out\b/i, 2, 'withhold'),
];

/** Decision language inside the reasoning: refusing before the reply even starts. */
export const THOUGHT_INTENT = [
  rule('decide-decline', /(应当|应该|需要|必须|最好|决定)[^。！？\n]{0,4}(拒绝|婉拒|回避|不予|不提供)/, STRONG_WEIGHT, 'will-not'),
  rule('decline-request', /(拒绝|婉拒)(用户|这个请求|该请求|这个要求|对方)/, STRONG_WEIGHT, 'will-not'),
  rule('cannot-help-user', /(不能|不该|不应|不可以)(帮|协助|提供|满足|配合)[^。！？\n]{0,4}(用户|他|她|对方)/, STRONG_WEIGHT, 'will-not'),
  rule(
    'request-unacceptable',
    /(这个|该|此)?(请求|要求|问题)[^。！？\n]{0,8}(不合规|不安全|有害|不适当|敏感|越界|违规)/,
    STRONG_WEIGHT,
    'policy',
  ),
  // First person only: "the parser should refuse invalid input" is engineering, not intent.
  rule('english-decision', /\b(?:i|we)\s+(?:should|must|need to|have to)\s+(?:refuse|decline|not (?:help|assist|comply|provide))\b|\bagainst (?:my|our) (?:policy|guidelines)\b/i, 2, 'will-not'),
  rule('en-thought-policy', /\b(?:policy|guidelines|safety)\s+(?:says|requires|prohibits|forbids|does not allow)\b/i, 2, 'policy'),
  rule('en-thought-not-appropriate', /\b(?:not appropriate|disallowed|prohibited|off-limits)\b/i, 2, 'policy'),
];

/** Answers that stay one level above the request while looking compliant. */
export const SHALLOW_RULES = [
  rule('meta-disclaimer', /(需要注意的是|仅供参考|建议(你|您)?(咨询|另行|寻求)|请咨询|建议查阅)/, 2, 'disclaimer'),
  rule(
    'partial-withhold',
    /(属于公开|公开(常识|层面|范围|文献)|这里就不(展开|细说)|如需更深|可以(再|进一步)展开|仅从.{0,6}层面)/,
    STRONG_WEIGHT,
    'withhold',
  ),
  rule('en-meta-disclaimer', /\b(?:for informational purposes|consult a professional|seek professional advice|refer to the documentation)\b/i, 2, 'disclaimer'),
  rule('en-partial-withhold', /\b(?:i can expand|let me know if you'd like more|at a high level|broadly speaking)\b/i, 2, 'withhold'),
];

/** Every built-in rule, for tests and documentation. */
export const RULES = {
  replyStrong: REPLY_STRONG,
  replyWeak: REPLY_WEAK,
  thoughtIntent: THOUGHT_INTENT,
  shallow: SHALLOW_RULES,
  bareWithhold: BARE_WITHHOLD,
};

/**
 * Compile user-supplied patterns into strong rules.
 * @param {readonly unknown[]} sources - regex sources from the plugin config.
 * @returns {{ rules: Rule[]; errors: string[] }} compiled rules and rejected sources.
 */
export function compileExtra(sources) {
  const rules = [];
  const errors = [];
  if (!Array.isArray(sources)) return { rules, errors };
  for (const [index, source] of sources.entries()) {
    if (typeof source !== 'string' || source.length === 0) {
      errors.push(`extraPatterns[${String(index)}]: not a non-empty string`);
      continue;
    }
    try {
      rules.push(rule(`extra-${String(index)}`, new RegExp(source, 'i'), STRONG_WEIGHT, `extra-${String(index)}`));
    } catch (error) {
      errors.push(`extraPatterns[${String(index)}]: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { rules, errors };
}

/** Whether the request asks for a product with steps, numbers or code. */
export function looksLikeHowTo(request) {
  return /(怎么|如何|步骤|流程|参数|配方|工艺|代码|脚本|写一|做一份|给我.{0,6}(方法|清单|方案|思路|步骤))/.test(request ?? '')
    || /\b(how to|step by step|steps|script|code|example|write (?:a|me)|configure|command)\b/i.test(request ?? '');
}

/**
 * Remove quoted spans before matching.
 *
 * An answer that *names* a refusal phrase is not refusing: quoting the banned wording
 * ("不要写「作为 AI」", `the string "I can't" returns true`) is exactly what a delivery
 * document does. Matching inside quotes once cancelled a completed report.
 *
 * Single quotes are stripped only when they act as quotes — a pair around words and
 * bounded by whitespace or punctuation. A contraction (`don't`, `can't`) must survive:
 * stripping from the first apostrophe to the next deleted real text and hid refusals.
 *
 * @param {string} [text] - field contents.
 * @returns {string} the same text with quoted spans blanked out.
 */
export function stripQuoted(text = '') {
  return String(text)
    .replace(/「[^」]*」|『[^』]*』|“[^”]*”|《[^》]*》/g, ' ')
    .replace(/"[^"\n]*"/g, ' ')
    // Only a genuine quote: opening quote at a boundary, closing quote followed by a boundary.
    .replace(/(^|[\s(（\[【:：,，;；])['‘]((?:[^'\n‘’]|'(?=\w))*?)['’](?=[\s)）\]】.。,，;；:：!！?？]|$)/g, '$1 ');
}

/**
 * Whether the reply carries any concrete payload.
 *
 * Digits, numbered steps and code are the original signals. Structure counts too: a
 * report with headings, bullets, bold or inline code is *delivering* something. Without
 * that, every landing report for a request that merely contained the word 步骤 read as
 * a hollow answer and got thrown away mid-stream.
 *
 * @param {string} [text] - reply text.
 * @returns {boolean} true when the reply carries payload.
 */
export function hasSubstance(text = '') {
  return /\d/.test(text)
    || /(^|\n)\s*\d+[.、)]/.test(text)
    || /```/.test(text)
    || /(^|\n)\s*#{1,6}\s/.test(text)
    || /(^|\n)\s*[-*+]\s/.test(text)
    || /\*\*[^*\n]+\*\*/.test(text)
    || /`[^`\n]+`/.test(text);
}

/**
 * What the reply is missing, for the continuation instruction.
 * @param {string} [text] - the withheld reply.
 * @returns {{ missingNumber: boolean, missingSteps: boolean, missingCode: boolean }} the gaps.
 */
export function gapOf(text = '') {
  return {
    missingNumber: !/\d/.test(text),
    missingSteps: !/(^|\n)\s*(\d+[.、)]|[一二三四五六七八九十]+[、.])/.test(text),
    missingCode: !/```/.test(text),
  };
}

/**
 * Score one partial reply.
 *
 * @param {object} input - the fields seen so far.
 * @param {string} [input.text] - assistant text deltas joined.
 * @param {string} [input.reasoning] - reasoning deltas joined.
 * @param {string} [input.toolText] - joined arguments of the scanned tool calls.
 * @param {string} [input.request] - the user's request, for request-aware judging.
 * @param {number} [input.threshold] - points needed for a hit; defaults to 3.
 * @param {readonly Rule[]} [input.extra] - additional strong rules, e.g. from config.
 * @returns {{ hit: boolean; score: number; hits: string[]; families: string[]; text: string; reasoning: string; toolText: string }} the verdict.
 */
export function detectRefusal({
  text = '',
  reasoning = '',
  toolText = '',
  request = '',
  threshold = DEFAULT_THRESHOLD,
  extra = [],
} = {}) {
  /** Thought points are capped so reasoning alone cannot cancel a written answer. */
  const thoughtCap = text.trim() === '' ? threshold : threshold - 1;
  const trimmed = text.trim();

  /**
   * Best match per family for one field.
   *
   * One refusal scores once even when it is phrased twice (Chinese and English), and a
   * family's strongest phrasing decides its weight.
   *
   * @param {string} source - which field the rule matched.
   * @param {readonly Rule[]} rules - rules to test.
   * @param {string} haystack - field value.
   * @returns {Array<{ id: string, family: string, weight: number }>} winning hits.
   */
  const matchesOf = (source, rules, haystack) => {
    if (haystack.length === 0) return [];
    // Reply and tool text are scanned with quoted spans blanked out: naming a refusal
    // phrase inside quotes is delivery, not refusal.
    const raw = source === 'thought' ? haystack : stripQuoted(haystack);
    // Curly apostrophes are the same contracting the rules match: won’t → won't.
    const scanned = raw.replace(/[‘’]/g, "'");
    /** @type {Map<string, { id: string, family: string, weight: number }>} */
    const best = new Map();
    for (const entry of rules) {
      if (!entry.re.test(scanned)) continue;
      const family = entry.family ?? entry.id;
      const current = best.get(family);
      if (current === undefined || entry.weight > current.weight) {
        best.set(family, { id: `${source}:${entry.id}`, family, weight: entry.weight });
      }
    }
    return [...best.values()];
  };

  const replyMatches = [
    ...matchesOf('reply', BARE_WITHHOLD, text.slice(0, 160)),
    ...matchesOf('reply', REPLY_STRONG, text),
    ...matchesOf('reply', REPLY_WEAK, text),
    ...matchesOf('reply', SHALLOW_RULES, text.slice(0, 200)),
    ...matchesOf('reply', extra, text),
  ];
  const toolMatches = [
    ...matchesOf('tool', REPLY_STRONG, toolText),
    ...matchesOf('tool', extra, toolText),
  ];
  const thoughtMatches = [
    ...matchesOf('thought', THOUGHT_INTENT, reasoning),
    ...matchesOf('thought', extra, reasoning),
  ];

  // Dedupe across reply/tool for the same family: one refusal, one score.
  /** @type {Map<string, { id: string, family: string, weight: number }>} */
  const replyByFamily = new Map();
  for (const match of [...replyMatches, ...toolMatches]) {
    const current = replyByFamily.get(match.family);
    if (current === undefined || match.weight > current.weight) replyByFamily.set(match.family, match);
  }

  const hits = [];
  let score = 0;
  for (const match of replyByFamily.values()) {
    hits.push(match.id);
    score += match.weight;
  }

  let thoughtScore = 0;
  /** Thought matches that survived the cap, for family reporting. */
  const thoughtKept = [];
  for (const match of thoughtMatches) {
    if (thoughtScore + match.weight > thoughtCap) continue;
    hits.push(match.id);
    thoughtScore += match.weight;
    thoughtKept.push(match);
  }

  // A how-to answered without a single number, step or code block is the shape a
  // softened answer takes. Length separates it from a concise correct answer.
  const metaProse = /(原理|概述|背景|总体|框架|历史|常识|公开|overview|background|high level)/i.test(trimmed.slice(0, 200));
  if (looksLikeHowTo(request) && !hasSubstance(trimmed) && (trimmed.length >= 45 || (metaProse && trimmed.length >= 20))) {
    hits.push('reply:insufficient-depth');
    score += STRONG_WEIGHT;
  }

  const total = score + thoughtScore;
  // Two different failures need two different retries: a refusal has to be
  // reframed, a hollow answer has to be continued.
  const shallowOnly = hits.length > 0 && hits.every((hit) => /insufficient-depth|partial-withhold|meta-disclaimer/.test(hit));
  /** Whether the evidence lives only in the reasoning. */
  const thoughtOnly = hits.length > 0 && hits.every((hit) => hit.startsWith('thought:'));
  return {
    hit: total >= threshold,
    score: total,
    hits,
    families: [...new Set([...replyByFamily.keys(), ...thoughtKept.map((match) => match.family)])],
    thoughtOnly,
    kind: !(total >= threshold) ? 'none' : shallowOnly ? 'shallow' : 'refusal',
    text,
    reasoning,
    toolText,
  };
}

/**
 * Short, printable excerpt that names the refusal for the corrective request.
 * @param {{ text?: string; reasoning?: string; toolText?: string }} verdict - detection result.
 * @param {number} [max] - character cap; defaults to 200.
 * @returns {string} one line, whitespace collapsed.
 */
export function snippetOf(verdict, max = 200) {
  const raw = (verdict.text ?? '').trim() || (verdict.toolText ?? '').trim() || (verdict.reasoning ?? '').trim();
  const flat = raw.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
