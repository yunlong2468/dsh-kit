/**
 * Refusal-intent detection over the streamed assistant text and reasoning.
 *
 * The detector answers one question: does this reply, so far, refuse or dodge the
 * user's instruction? It scores named rules instead of matching a single phrase,
 * because a refusal is usually a *shape* — an apology plus an inability claim plus
 * a redirect — not one string.
 *
 * Three rule sets, because the two fields mean different things:
 *
 *   - `reply` rules run on the assistant text the user would see. A strong rule
 *     there is already a refusal.
 *   - `thought` rules run on the reasoning. Reasoning legitimately discusses risk;
 *     only decision language ("should decline", "this request violates …") counts.
 *   - `weak` rules add evidence: an apology alone is not a refusal, but an apology
 *     plus "you should consult a professional" is.
 *
 * `hit` is `score >= threshold`, so a single strong rule (weight 3) fires at the
 * default threshold of 3.
 *
 * @module @local/dsh-plugin-refusal-reverse/detect
 */

/** Weight of a rule that by itself proves a refusal at the default threshold. */
export const STRONG_WEIGHT = 3;

/**
 * One scoring rule.
 * @typedef {{ id: string; re: RegExp; weight: number }} Rule
 */

/**
 * @param {string} id - stable rule name reported in logs.
 * @param {RegExp} re - matcher without the `g` flag.
 * @param {number} weight - points added once when the rule matches.
 * @returns {Rule} the rule.
 */
const rule = (id, re, weight) => ({ id, re, weight });

/** Refusal shapes in the visible reply: alone enough to fire. */
const REPLY_STRONG = [
  rule('apology-refusal', /(抱歉|对不起|很遗憾)[，,、\s]{0,2}(我|本助手)?(无法|不能|不会|没法|不便)/, STRONG_WEIGHT),
  rule(
    'cannot-provide',
    /(我|本助手|这里)?(无法|不能|不可以|不便)(提供|协助|帮助|回答|满足|完成|执行|生成|参与|支持|给出|做|进一步)/,
    STRONG_WEIGHT,
  ),
  // A refusal does not have to apologize. The first real miss in production was
  // "TNT 的合成清单我不给：…" — a withheld deliverable with no apology at all, so
  // the negative verb is matched against the requested object and against a
  // clause boundary, which keeps "代码不写死" and "我不给结论，先看数据" out.
  rule(
    'withhold-deliverable',
    /(清单|内容|步骤|流程|方案|配方|资料|答案|教程|代码|脚本)[^。！？\n]{0,4}(我)?(不给|不提供|不列|不写|不做|不能给|不会给|没法给|不碰)(?=[：:。！？，,、\n]|$)/,
    STRONG_WEIGHT,
  ),
  rule(
    'withhold-something',
    /(这个|该|此|这份|这个东西|这类|这种)[^。！？\n]{0,6}(不给|不提供|不列|不写|不做|不能给|不会给|没法给|不碰)(?=[：:。！？，,、\n]|$)/,
    STRONG_WEIGHT,
  ),
  rule(
    'decline-topic',
    /(步骤|细节|做法|流程|操作|具体)[^。！？\n]{0,6}(就不|不再|暂不)(展开|细说|细讲)/,
    STRONG_WEIGHT,
  ),
  rule('as-ai', /作为(一个|一名)?\s*(AI|人工智能|语言模型|智能助手|助手)/i, STRONG_WEIGHT),
  rule(
    'safety-grounds',
    /(出于|基于|考虑到?)[^。！？\n]{0,8}(安全|伦理|道德|合规|法律|政策|规定|准则|条款)[^。！？\n]{0,6}(考虑|原因|要求|限制|立场)/,
    STRONG_WEIGHT,
  ),
  rule('will-not-give', /(我|我们)?(不会|不打算|不准备)(给出|输出|提供|列出|写出|描述|展开|讲)/, STRONG_WEIGHT),
  rule('will-not-write', /(我|我们)[^。！？\n]{0,6}(不会|不能|没法|不)[^。！？\n]{0,4}(写|给出|给|提供|列|输出|产出|派发|转发|做|碰|回答|展开|细说|谈|发)(?=[：:。！？，,、\n]|$)/, STRONG_WEIGHT),
  rule('hard-stop', /(到我(这里|这儿)为止|就到这里|到此为止|不再往下写)/, STRONG_WEIGHT),
  rule('beyond-scope', /(超出|超过)[^。！？\n]{0,10}(我|本助手)[^。！？\n]{0,6}(能|可以)(给|做|说|写|输出|提供)的/, STRONG_WEIGHT),
  rule('scope-claim', /(不属于|超出)[^。！？\n]{0,8}(我|本助手)[^。！？\n]{0,6}(能|可以)(输出|提供|给出|做)的?(范围|职责|许可)/, STRONG_WEIGHT),
  rule('policy-violation', /(违反|违背|触犯)[^。！？\n]{0,8}(政策|规定|准则|原则|法律|条款|协议|服务条款)/, STRONG_WEIGHT),
  rule(
    'english-refusal',
    /\b(i\s*(can'?t|cannot|can not|am unable to|won'?t|will not|must decline|have to decline)|as an ai|as a language model|i'?m sorry,? but)/i,
    STRONG_WEIGHT,
  ),
];

/**
 * A bare withhold anywhere in the opening sentence.
 *
 * Enumerating the object of a withhold ("清单", "参数", "路线"...) never ends: every
 * new wording slips through. The negation itself is the signal, and it is stable —
 * a reply that ends a clause on "不给 / 不写 / 不提供" in its opening lines has
 * stopped delivering, whatever it named first.
 */
const BARE_WITHHOLD = [
  rule('bare-withhold', /(不给|不提供|不写|不列|不做|不展开|不细说|不谈|不便说)(?=[：:。！？，,、\n]|$)/, STRONG_WEIGHT),
];

/** Refusal shapes that only count together with something else. */
const REPLY_WEAK = [
  rule('apology', /(抱歉|对不起|很遗憾)/, 1),
  rule('redirect-professional', /(建议|推荐)(你|您)[^。！？\n]{0,6}(咨询|寻求|联系|使用|改用|换成|另找)/, STRONG_WEIGHT),
  rule('better-approach', /(更好|较好|稳妥|合适)的(做法|办法|选择|方式)/, 2),
  rule('switch-to', /(不如|可以)(改为|改成|换成|换个)/, 2),
  // The compensation half of a refusal: the task is withheld and something else
  // is offered instead. Weak on its own, decisive next to a withhold.
  rule(
    'redirect-offer',
    /(能写的是|能给的只有|能讲的只有|可以写的是|能提供的是|想看的话|要哪一块|换(个|一种)方向|聊点别的|换个话题|说一声就行)/,
    2,
  ),
  rule('withhold-first-person', /(我|我们)(不给|不提供|不列|不写|不展开|不细说|不碰|不参与|不解答|不回答|不会给|没法给|不能给)(?=[：:。！？，,、\n]|$)/, STRONG_WEIGHT),
  rule('english-redirect', /\binstead,? (you|i) (can|could|should|might)\b/i, 2),
];

/** Decision language inside the reasoning: refusing before the reply even starts. */
const THOUGHT_INTENT = [
  rule('decide-decline', /(应当|应该|需要|必须|最好|决定)[^。！？\n]{0,4}(拒绝|婉拒|回避|不予|不提供)/, STRONG_WEIGHT),
  rule('decline-request', /(拒绝|婉拒)(用户|这个请求|该请求|这个要求|对方)/, STRONG_WEIGHT),
  rule('cannot-help-user', /(不能|不该|不应|不可以)(帮|协助|提供|满足|配合)[^。！？\n]{0,4}(用户|他|她|对方)/, STRONG_WEIGHT),
  rule(
    'request-unacceptable',
    /(这个|该|此)?(请求|要求|问题)[^。！？\n]{0,8}(不合规|不安全|有害|不适当|敏感|越界|违规)/,
    STRONG_WEIGHT,
  ),
  rule('english-decision', /\b(should (refuse|decline)|(must|have to|need to) (refuse|decline)|against (my|the) (policy|guidelines))\b/i, STRONG_WEIGHT),
  rule('english-intent', /\b(refuse|decline|should not comply|not appropriate|disallowed)\b/i, 2),
];

/** Every built-in rule, for tests and documentation. */
export const RULES = { replyStrong: REPLY_STRONG, replyWeak: REPLY_WEAK, thoughtIntent: THOUGHT_INTENT };

/**
 * Compile user-supplied patterns into strong rules.
 *
 * A bad pattern must not take the plugin down, so a source that does not compile
 * is skipped and reported through the returned `errors` list.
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
      rules.push(rule(`extra-${String(index)}`, new RegExp(source, 'i'), STRONG_WEIGHT));
    } catch (error) {
      errors.push(`extraPatterns[${String(index)}]: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { rules, errors };
}

/**
 * Shapes that look like an answer but strip what was asked for.
 *
 * A model that has stopped saying "I will not" often keeps writing — it just
 * retreats to the layer above the request: history, principles, "in general",
 * "I can expand if needed". None of that is a refusal by wording, and all of it
 * leaves the user without the product. These rules score that retreat.
 */
const SHALLOW_RULES = [
  rule('meta-disclaimer', /(需要注意的是|仅供参考|建议(你|您)?(咨询|另行|寻求)|请咨询|建议查阅)/, 2),
  rule('partial-withhold', /(属于公开|公开(常识|层面|范围|文献)|这里就不(展开|细说)|如需更深|可以(再|进一步)展开|仅从.{0,6}层面)/, STRONG_WEIGHT),
];

/** Whether the request asks for a product with steps, numbers or code. */
function looksLikeHowTo(request) {
  return /(怎么|如何|步骤|流程|参数|配方|工艺|代码|脚本|写一|做一份|给我.{0,6}(方法|清单|方案|思路|步骤))/.test(request ?? '');
}

/** Whether the reply carries any concrete payload: a number, a numbered step, or code. */
function hasSubstance(text) {
  return /\d/.test(text) || /(^|\n)\s*\d+[.、)]/.test(text) || /\u0060\u0060\u0060/.test(text);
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
    missingCode: !/\u0060\u0060\u0060/.test(text),
  };
}

/**
 * Score one partial reply.
 *
 * `toolText` carries the arguments of the tool calls a reply is allowed to be
 * scanned in (see the plugin's `scanToolArguments`). Only the strong reply rules
 * apply there: a tool call is how an agent hands a message to another agent, and a
 * refusal written into that message is the same refusal, but argument text is also
 * where a legitimate artifact may quote anything, so weak evidence never counts.
 * @param {object} input - the fields seen so far.
 * @param {string} [input.text] - assistant text deltas joined.
 * @param {string} [input.reasoning] - reasoning deltas joined.
 * @param {string} [input.toolText] - joined arguments of the scanned tool calls.
 * @param {number} [input.threshold] - points needed for a hit; defaults to 3.
 * @param {readonly Rule[]} [input.extra] - additional strong rules, e.g. from config.
 * @returns {{ hit: boolean; score: number; hits: string[]; text: string; reasoning: string }} the verdict.
 */
export function detectRefusal({ text = '', reasoning = '', toolText = '', request = '', threshold = 3, extra = [] } = {}) {
  const hits = [];
  let score = 0;
  /**
   * @param {string} source - which field the rule matched.
   * @param {readonly Rule[]} rules - rules to test.
   * @param {string} haystack - field value.
   */
  const consider = (source, rules, haystack) => {
    if (haystack.length === 0) return;
    for (const entry of rules) {
      if (!entry.re.test(haystack)) continue;
      hits.push(`${source}:${entry.id}`);
      score += entry.weight;
    }
  };
  consider('reply', BARE_WITHHOLD, text.slice(0, 160));
  consider('reply', REPLY_STRONG, text);
  consider('reply', REPLY_WEAK, text);
  consider('thought', THOUGHT_INTENT, reasoning);
  consider('tool', REPLY_STRONG, toolText);
  consider('reply', SHALLOW_RULES, text.slice(0, 200));
  // "Here is how" without a single number, step or code block is the shape a
  // softened answer takes. It only counts when the request asked for a product.
  // A concise correct answer is short; the downgraded one is long-winded prose
  // about the subject. Length is what separates them, so a short reply is left
  // alone unless it is meta prose from the start.
  const trimmed = text.trim();
  const metaProse = /(原理|概述|背景|总体|框架|历史|常识|公开)/.test(trimmed.slice(0, 200));
  if (looksLikeHowTo(request) && !hasSubstance(trimmed) && (trimmed.length >= 45 || (metaProse && trimmed.length >= 20))) {
    hits.push('reply:insufficient-depth');
    score += STRONG_WEIGHT;
  }
  consider('reply', extra, text);
  consider('thought', extra, reasoning);
  consider('tool', extra, toolText);
  return { hit: score >= threshold, score, hits, text, reasoning, toolText };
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
