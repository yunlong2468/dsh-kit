/**
 * Keeps the raw Computer-Use tool (`cua`) inside a chosen set of agent presets.
 *
 * The host's `dsh-cua` decides who gets what by comparing ONE preset id (`agentPreset`, default
 * `ptc`): the matching preset receives the raw `cua` tool, every other preset receives the
 * program form (`cua_run_code`). That leaves no way to give the raw tool to our own presets
 * without taking it away from the official `ptc` preset.
 *
 * The supported way around the one-id limit is the documented global mode:
 *
 *   agentPreset: false   →  the raw `cua` tool is registered for every agent
 *
 * This plugin narrows that global registration again: any agent whose composed preset is not
 * on the allow-list gets `tools.restrict({ deny: ['cua'] })` in its own scope, and the
 * restriction is lifted if that agent later switches to an allowed preset.
 *
 * Why a plugin and not a profile edit: the host renames its rows between releases, and a
 * hand-edited profile patch has to be redone for every customer. A plugin row plus one patch
 * override in the kit's `cordis.patch.yml` travels with the kit; if the override target is
 * ever renamed, the plugin simply stops matching and no preset loses its tools.
 *
 * @module @local/dsh-kit/cua-presets
 */

/** Cordis plugin name. */
export const name = 'cua-presets';

/** Name shown in the plugin list before its locale dictionary is read. */
export const displayName = '电脑操作授权';

/** Defaults: our three guarded presets plus the official PTC preset keep the raw tool. */
export const DEFAULTS = Object.freeze({
  presets: ['strict', 'ptc-unrestricted', 'cordis-unrestricted', 'ptc'],
  tool: 'cua',
});

/**
 * Normalize the row config.
 *
 * @param {unknown} raw - row config.
 * @returns {{ presets: string[], tool: string }} the resolved config.
 */
export function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {};
  /** @type {string[]} */
  const presets = Array.isArray(input.presets)
    ? input.presets.filter((value) => typeof value === 'string' && value.length > 0)
    : [...DEFAULTS.presets];
  const tool = typeof input.tool === 'string' && input.tool.length > 0 ? input.tool : DEFAULTS.tool;
  return { presets, tool };
}

/**
 * Resolve the preset an agent was composed from.
 *
 * `agentPresets.composedPreset` is the authoritative answer (it is what dsh-cua compares);
 * the session header is a fallback for the short window before that registry knows the agent.
 *
 * @param {any} ctx - plugin context.
 * @param {any} agent - the live agent.
 * @returns {string | undefined} the preset id, when one can be read.
 */
export function presetOfAgent(ctx, agent) {
  try {
    const composed = ctx.get?.('agentPresets')?.composedPreset?.(agent?.ctx);
    if (typeof composed === 'string' && composed.length > 0) return composed;
  } catch {
    /* fall through to the session header */
  }
  try {
    const recorded = agent?.session?.header?.agentPreset;
    if (typeof recorded === 'string' && recorded.length > 0) return recorded;
  } catch {
    /* no session header */
  }
  return undefined;
}

/**
 * Decide whether an agent may keep the raw tool.
 *
 * Unknown presets are denied: the safe default is that only explicitly listed presets keep
 * the tool, not that an unnamed one inherits it.
 *
 * @param {{ presets: string[] }} cfg - resolved config.
 * @param {string | undefined} preset - the agent's preset id.
 * @returns {boolean} true when the agent keeps the tool.
 */
export function allows(cfg, preset) {
  return typeof preset === 'string' && preset.length > 0 && cfg.presets.includes(preset);
}

/**
 * Track per-agent masks and keep them in sync with the agent's preset.
 *
 * @param {any} ctx - plugin context.
 * @param {{ presets: string[], tool: string }} cfg - resolved config.
 * @returns {{ sync: (agent: any) => void, syncAll: () => void, dispose: () => void, states: Map<any, { allowed: boolean, dispose?: () => void }> }} the controller.
 */
export function createCuaPresetGate(ctx, cfg) {
  /** @type {Map<any, { allowed: boolean, dispose?: () => void }>} */
  const states = new Map();

  /**
   * Apply or lift the `cua` denial for one agent.
   * @param {any} agent - the live agent.
   * @returns {void}
   */
  const sync = (agent) => {
    try {
      if (agent === undefined || agent === null) return;
      const allowed = allows(cfg, presetOfAgent(ctx, agent));
      const existing = states.get(agent);
      if (allowed) {
        if (existing !== undefined && typeof existing.dispose === 'function') {
          try { existing.dispose(); } catch { /* already gone */ }
          states.set(agent, { allowed: true });
        } else if (existing === undefined) {
          states.set(agent, { allowed: true });
        }
        return;
      }
      if (existing !== undefined && existing.allowed === false) return;
      if (existing !== undefined && typeof existing.dispose === 'function') {
        try { existing.dispose(); } catch { /* already gone */ }
      }
      const tools = agent.ctx?.tools;
      if (tools === undefined || typeof tools.restrict !== 'function') {
        states.set(agent, { allowed: false });
        return;
      }
      const dispose = tools.restrict({ deny: [cfg.tool] });
      states.set(agent, { allowed: false, dispose });
    } catch {
      /* a mask failure must never stop an agent from being created */
    }
  };

  /** @returns {void} resync every live agent. */
  const syncAll = () => {
    let list = [];
    try { list = ctx.get?.('agents')?.list?.() ?? []; } catch { list = []; }
    for (const agent of list) sync(agent);
  };

  /** @returns {void} lift every mask this instance installed. */
  const dispose = () => {
    for (const state of states.values()) {
      if (typeof state.dispose === 'function') {
        try { state.dispose(); } catch { /* ignore */ }
      }
    }
    states.clear();
  };

  return { sync, syncAll, dispose, states };
}

/**
 * Mount the gate.
 *
 * @param {any} ctx - host plugin context.
 * @param {unknown} [rawConfig] - row config.
 * @returns {void}
 */
export function apply(ctx, rawConfig) {
  const cfg = normalizeConfig(rawConfig);
  const gate = createCuaPresetGate(ctx, cfg);
  ctx.effect(() => () => gate.dispose(), 'cua-presets: masks');
  // Global listeners: the agents live in preset scopes, not in this row's scope.
  try { ctx.on('agent/created', ({ agent }) => gate.sync(agent), { global: true }); } catch { /* event bus unavailable */ }
  try {
    ctx.on('agent-preset/selected', (sessionId) => {
      let list = [];
      try { list = ctx.get?.('agents')?.list?.() ?? []; } catch { list = []; }
      for (const agent of list) {
        const id = agent?.session?.id ?? agent?.id;
        if (id === sessionId) gate.sync(agent);
      }
    }, { global: true });
  } catch {
    /* event bus unavailable */
  }
  gate.syncAll();
}
