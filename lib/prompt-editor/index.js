/**
 * Host half of `dsh-plugin-prompt-editor`.
 *
 * Mounts one route and nothing else: the strict preset reads its prompt through
 * `@local/dsh-preset-strict/persona`, and this plugin is only the way a person edits that
 * text. Keeping the two halves in separate packages is what lets the preset keep working
 * when the editor is not installed — it simply renders the shipped defaults.
 *
 * **Self-contained on purpose.** This module used to import the store from the preset's
 * package. A cross-package import from a locally linked plugin is the one structural
 * difference it had from the plugins that load reliably, and the client module for this
 * package stayed in `loading` at boot twice, which took the application down and made it
 * disable third-party plugins. The store is therefore duplicated here, and a test asserts
 * the two copies agree on the shipped defaults and on every validation outcome — drift is
 * caught by the suite rather than by someone's prompt silently changing.
 *
 * **The `applied` probe is a file read, not a guess.** The page needs to know whether the
 * preset on this machine actually consumes the store; otherwise someone could edit text,
 * see "saved", and wonder why nothing changed. The signal is the preset definition itself:
 * the linked package's `cordis.patch.yml` is inspected for the editable persona row.
 *
 * @module dsh-plugin-prompt-editor
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as store from './store.js';
import * as history from './history.js';

import { ROUTE_PATH, createPromptRouteHandler } from './route.js';

/**
 * The browser editor, injected into the page as an inline script.
 *
 * Read once here rather than served over a route: an inline row cannot 404, and a
 * `script-src` row that fails to load rejects the whole Web boot. See the script's own
 * header for why this is not a client module.
 */
const EDITOR_SCRIPT = readFileSync(fileURLToPath(new URL('./editor.js', import.meta.url)), 'utf8');
import { registerTools } from './tool.js';

/** Cordis plugin name. */
export const name = 'prompt-editor';

/** The tool surface is the primary interface, so the tools service is required. */
export const inject = ['tools'];

/** The row name the preset must use for the store to have any effect. */
const EDITABLE_ROW = '@local/dsh-preset-strict/persona';

/**
 * Candidate directories for the preset package.
 *
 * The editor no longer imports the preset (a cross-package import from a locally linked
 * plugin is a liability this feature already paid for), so it cannot rely on module
 * resolution alone. It looks in the places the package can actually be:
 *
 * 1. through a link this package can resolve, when one exists;
 * 2. beside this package, which is the local development layout;
 * 3. inside each profile's `node_modules`, where `link:` dependencies are placed.
 *
 * A missing answer only costs a warning, so this is allowed to come back empty.
 *
 * @returns {string[]} candidate directories, most specific first.
 */
function presetPackageCandidates() {
  const candidates = [];
  try {
    candidates.push(dirname(fileURLToPath(import.meta.resolve('@local/dsh-preset-strict/package.json'))));
  } catch {
    // Not resolvable from here; the remaining candidates do not need it to be.
  }
  candidates.push(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'preset-strict'));
  const profiles = join(homedir(), '.dsh', 'profiles');
  try {
    for (const entry of readdirSync(profiles, { withFileTypes: true })) {
      if (entry.isDirectory()) candidates.push(join(profiles, entry.name, 'node_modules', '@local', 'dsh-preset-strict'));
    }
  } catch {
    // No profiles directory: nothing to add.
  }
  return candidates;
}

/**
 * Locate the linked preset package, or undefined when it is not installed.
 * @returns {string | undefined} the package directory.
 */
function presetPackageDirectory() {
  for (const candidate of presetPackageCandidates()) {
    if (existsSync(join(candidate, 'cordis.patch.yml'))) return candidate;
  }
  return undefined;
}

/**
 * Whether the preset definition points at the editable persona row.
 * @returns {boolean | undefined} true/false, or undefined when it cannot be determined.
 */
export function presetUsesEditablePersona() {
  const directory = presetPackageDirectory();
  if (directory === undefined) return undefined;
  try {
    const patch = readFileSync(join(directory, 'cordis.patch.yml'), 'utf8');
    return patch.includes(EDITABLE_ROW);
  } catch {
    return undefined;
  }
}

/**
 * The name the preset definition gives itself, as the mode selector and the session header
 * show it ("严格指令").
 *
 * The browser half gates its surfaces on the session's preset, and the page has no
 * programmatic access to that value: it can only read the label the application renders. That
 * label is the declared name, so the host hands it over instead of letting the script guess a
 * literal it might have been renamed away from.
 *
 * @returns {string | undefined} the declared name, or undefined when unknown.
 */
export function presetDeclaredName() {
  const directory = presetPackageDirectory();
  if (directory === undefined) return undefined;
  try {
    const patch = readFileSync(join(directory, 'cordis.patch.yml'), 'utf8');
    const at = patch.search(/^\s*id:\s*strict\s*$/m);
    if (at < 0) return undefined;
    const found = /^\s+name:\s*(.+)$/m.exec(patch.slice(at));
    return found?.[1]?.trim();
  } catch {
    return undefined;
  }
}

/**
 * Mount the browser-facing route when a web carrier is present.
 *
 * `ctx.inject([...], callback)` awaits the service instead of sampling it: the plugin
 * activates before the webserver does, and an earlier version of the sibling plugin read
 * it once, found it undefined, and silently never mounted its route.
 *
 * @param {any} ctx - host plugin context.
 * @returns {void}
 */
function mountRoute(ctx) {
  const logger = ctx.logger;
  if (typeof ctx.inject !== 'function') {
    logger?.debug('prompt-editor: context has no inject; the settings route is not mounted');
    return;
  }

  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.webServer ?? webCtx.get?.('webServer');
    if (webServer === undefined) {
      logger?.debug('prompt-editor: webServer resolved without a value; the settings route is not mounted');
      return;
    }

    const handler = createPromptRouteHandler({
      store,
      applied: presetUsesEditablePersona,
      history,
      presetName: presetDeclaredName,
    });
    webCtx.effect(
      () => webServer.register({ kind: 'exact', path: ROUTE_PATH, handler }),
      'prompt-editor: settings route',
    );
    logger?.debug('prompt-editor: settings route mounted at %s', ROUTE_PATH);
  });
}

/**
 * Ask the web shell to place the editor script in the page.
 *
 * `webserver/index-inject` rows are applied by the page before anything else runs: `global`
 * assignments, inline `script`, `script-src`, `style` and `html` rows. An inline script is
 * the safe one — it cannot fail to load, and if it throws the page continues, unlike a
 * client module whose activation failure is fatal to the Web boot audit.
 *
 * @param {any} ctx - host plugin context.
 * @returns {void}
 */
function mountInjection(ctx) {
  if (typeof ctx.on !== 'function') {
    ctx.logger?.debug('prompt-editor: context has no events; the editor script is not injected');
    return;
  }
  ctx.on('webserver/index-inject', (table) => {
    if (!Array.isArray(table)) return;
    table.push({ kind: 'script', placement: 'body', text: EDITOR_SCRIPT });
  });
  ctx.logger?.debug('prompt-editor: editor script registered for index injection');
}

/**
 * Register the plugin.
 *
 * Tools are the primary surface: they need no browser module, and the browser module is
 * exactly what failed to activate on three boots. The HTTP route stays mounted for the
 * settings page once that is fixed, and costs nothing while it has no client.
 *
 * @param {any} ctx - host plugin context.
 * @returns {void}
 */
export function apply(ctx) {
  // A host entry that throws fails the profile's boot, and the recovery that follows strips
  // third-party plugins and resets the patch layer. Registering a tool is not worth that:
  // report and carry on, so a broken dependency degrades this plugin alone.
  try {
    registerTools(ctx, store, presetUsesEditablePersona);
  } catch (error) {
    ctx.logger?.warn('prompt-editor: the tool could not be registered: %s', String(error?.message ?? error));
  }
  try {
    mountInjection(ctx);
  } catch (error) {
    ctx.logger?.warn('prompt-editor: the editor script could not be injected: %s', String(error?.message ?? error));
  }
  mountRoute(ctx);
}
