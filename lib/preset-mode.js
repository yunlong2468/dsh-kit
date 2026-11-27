/**
 * Declare one agent preset from the row's config.
 *
 * The shipped declaration plugin reports the same title and description for every
 * row it serves, which makes three modes indistinguishable in the plugin page. A
 * thin local wrapper gives each row its own package subpath, and therefore its own
 * locale entry and icon, while the definition itself stays exactly where it was:
 * in the row's \`config\`.
 *
 * @module @local/dsh-kit/preset-mode
 */

/** The registry this row declares into. */
export const inject = ['agentPresets'];

/**
 * Register the preset described by the row config.
 * @param {any} ctx - host plugin context.
 * @param {any} config - PresetDefinition.
 */
export async function apply(ctx, config) {
  if (config === null || typeof config !== 'object' || typeof config.id !== 'string') {
    throw new Error('preset-mode: the row config needs an id');
  }
  await ctx.agentPresets.register(config);
}
