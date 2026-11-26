/**
 * The model-facing way to edit the strict prompt.
 *
 * The settings page is the nicer surface, but its client half is what left a Web boot entry
 * in `loading` and took the application down — three times, the last one after it had been
 * made dependency-free and unable to throw from `apply`. Until that is understood, the
 * editing path must not depend on a browser module at all, so it is a tool: ask, and the
 * text changes. The same store backs both surfaces, so whatever fixes the page later needs
 * no second mechanism.
 *
 * @module dsh-plugin-prompt-editor/tool
 */

import { defineTool } from '@deepseek-ai/dsh-tools';

/** Tool name, stable because prompts and habits refer to it. */
export const TOOL_NAME = 'strict_prompt';

/**
 * Read the current draft, falling back to the shipped text.
 *
 * Every field here must be lossless JSON and declared in the output schema: since 0.2.3 the
 * tool pipeline snapshots the returned value, rejects a non-JSON one (`undefined` included),
 * and validates it against `output.schema` before rendering. `readStore` carries the
 * effective text only, so the shipped defaults come from `defaultsFor` — reading
 * `read.defaults` produced `undefined` and failed the whole call with
 * "value is not lossless JSON".
 *
 * @param {any} store - the store module.
 * @returns {any} the snapshot the tool renders.
 */
function snapshot(store) {
  const read = store.readStore(store.DEFAULT_PRESET);
  return {
    prefix: read.prefix,
    suffix: read.suffix,
    defaults: store.defaultsFor(store.DEFAULT_PRESET),
    source: read.source,
    path: read.path,
    ...(read.updatedAt === undefined ? {} : { updatedAt: read.updatedAt }),
  };
}

/**
 * Render the current prompt as text the model can show the user.
 * @param {any} value - the tool result.
 * @param {boolean} warnNotApplied - whether the preset ignores the store.
 * @returns {any[]} render nodes.
 */
function render(value, warnNotApplied) {
  const lines = [
    value.source === 'store'
      ? `当前用的是你编辑过的文本（保存在 ${value.path}）。`
      : '当前是内置默认文本（还没编辑过）。',
    '',
    '开头（身份）:',
    value.prefix,
    '',
    '结尾（常驻规则）:',
    value.suffix,
  ];
  if (warnNotApplied) {
    lines.push(
      '',
      '注意：这个预设还没有改用可编辑的 persona 行，所以改存储不会生效。需要预设的 cordis.patch.yml 里 persona 行是 @local/dsh-preset-strict/persona。',
    );
  }
  return [{ type: 'text', text: lines.join('\n') }];
}

/**
 * Register the tool on one context.
 * @param {any} ctx - host plugin context.
 * @param {any} store - the store module.
 * @param {() => boolean | undefined} appliedProbe - whether the preset consumes the store.
 * @returns {void}
 */
export function registerTools(ctx, store, appliedProbe) {
  ctx.tools.register(
    defineTool({
      name: TOOL_NAME,
      description:
        'Read or edit the system prompt of the 严格指令 (strict) mode. action=show returns the current text; action=write replaces the given part(s) and returns the new text; action=reset removes the edit and returns the shipped text. A write applies to sessions using that mode from their next model request. Omitted parts keep their current value, so changing only the ending does not require resending the beginning.',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: ['show', 'write', 'reset'],
          description: 'show reads, write replaces the given parts, reset restores the shipped text.',
        },
        prefix: {
          type: 'string',
          description: 'New opening (identity) text. Omit to keep the current opening.',
        },
        suffix: {
          type: 'string',
          description: 'New ending (standing rules) text. Omit to keep the current ending.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            changed: { type: 'boolean', required: true },
            prefix: { type: 'string', required: true },
            suffix: { type: 'string', required: true },
            // The shipped text, so the caller can show what a reset would restore.
            defaults: {
              type: 'object',
              required: true,
              additionalProperties: false,
              properties: {
                prefix: { type: 'string', required: true },
                suffix: { type: 'string', required: true },
              },
            },
            source: { type: 'string', required: true },
            path: { type: 'string', required: true },
            updatedAt: { type: 'string' },
            applied: { type: 'boolean' },
            reason: { type: 'string' },
            detail: { type: 'string' },
          },
        },
        render: (_args, value) => render(value, value.applied === false || value.reason !== undefined),
      },
      execute(args) {
        const preset = store.DEFAULT_PRESET;
        let changed = false;
        let reason;
        let detail;

        if (args.action === 'write') {
          const current = store.readStore(preset);
          const draft = {
            prefix: args.prefix ?? current.prefix,
            suffix: args.suffix ?? current.suffix,
          };
          const written = store.writeStore(preset, draft);
          if (written.ok === false) {
            // The detail is what makes a refusal actionable — for `malformed-template` it
            // names the offset and the offending `{{…}}` — so it must travel with the reason
            // instead of being collected and dropped.
            return Promise.resolve({
              changed: false,
              ...snapshot(store),
              reason: written.reason,
              ...(written.detail === undefined ? {} : { detail: written.detail }),
            });
          }
          changed = true;
        } else if (args.action === 'reset') {
          const reset = store.resetStore(preset);
          changed = reset.removed === true;
          if (reset.ok === false) {
            reason = reset.reason;
            detail = reset.detail;
          }
        }

        let applied;
        try {
          applied = appliedProbe();
        } catch {
          applied = undefined;
        }

        return Promise.resolve({
          changed,
          ...snapshot(store),
          ...(applied === undefined ? {} : { applied }),
          ...(reason === undefined ? {} : { reason }),
          ...(detail === undefined ? {} : { detail }),
        });
      },
    }),
  );
}
