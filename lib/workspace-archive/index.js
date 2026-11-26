/**
 * Archived sessions leave their workspace; unarchiving puts them back.
 *
 * Archiving is a visibility flag, not a move: the session keeps its workspace id,
 * so the sidebar keeps listing it under the directory's group. The "ungrouped"
 * bucket is exactly the set of sessions with no workspace, so an archived session
 * lands there only when its accounting slot is cleared.
 *
 * This module keeps the two actions together: on archive it detaches the session
 * from whichever workspace holds it and remembers that workspace; on unarchive it
 * attaches the session back to the remembered one. The memory is a small JSON file
 * beside the package, because a restart between the two actions must not lose it.
 *
 * @module dsh-kit/workspace-archive
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Cordis plugin name. */
export const name = 'workspace-archive';

/** The registry that owns workspace membership. */
export const inject = ['workspaceRegistry'];

/** Where the archive→workspace map lives. */
const STORE = fileURLToPath(new URL('../../archive-map.json', import.meta.url));

/**
 * Read the persistence map, tolerating a missing or damaged file.
 * @returns {Record<string, string>} session id → workspace id.
 */
function readMap() {
  try {
    const parsed = JSON.parse(readFileSync(STORE, 'utf8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Write the map, best effort.
 * @param {Record<string, string>} map - entries to persist.
 */
function writeMap(map) {
  try {
    writeFileSync(STORE, `${JSON.stringify(map, null, 2)}\n`);
  } catch {
    /* the action still happened; the restore hint is a convenience */
  }
}

/**
 * Find the workspace currently holding a session.
 * @param {any} registry - workspace registry service.
 * @param {string} sessionId - the session.
 * @returns {any} the workspace, or undefined.
 */
function ownerOf(registry, sessionId) {
  for (const workspace of registry.list()) {
    if ((workspace.sessionIds ?? []).some((id) => String(id) === String(sessionId))) return workspace;
  }
  return undefined;
}

/**
 * Session id carried by one workspace lifecycle event.
 * @param {any} request - event payload.
 * @returns {string | undefined} the id, when the payload names one.
 */
function sessionIdOf(request) {
  return request?.sessionId ?? request?.session?.id ?? request?.id;
}

/**
 * Install both directions on the workspace lifecycle.
 * @param {any} ctx - host plugin context.
 */
export function apply(ctx) {
  const registry = ctx.workspaceRegistry;

  ctx.on('workspace/session-archived', async (request) => {
    try {
      const sessionId = sessionIdOf(request);
      if (sessionId === undefined) return;
      const workspace = ownerOf(registry, sessionId);
      if (workspace === undefined) return;
      const map = readMap();
      map[String(sessionId)] = String(workspace.id);
      writeMap(map);
      await workspace.detachSession(sessionId);
      ctx.logger?.debug('workspace-archive: detached %s from %s', String(sessionId), String(workspace.id));
    } catch (error) {
      ctx.logger?.warn('workspace-archive: archive detach failed: %o', error);
    }
  });

  ctx.on('workspace/session-unarchiving', async (request) => {
    try {
      const sessionId = sessionIdOf(request);
      if (sessionId === undefined) return;
      const map = readMap();
      const workspaceId = map[String(sessionId)];
      if (workspaceId === undefined) return;
      const workspace = registry.get(workspaceId);
      if (workspace === undefined) return;
      await workspace.attachSession(sessionId);
      delete map[String(sessionId)];
      writeMap(map);
      ctx.logger?.debug('workspace-archive: reattached %s to %s', String(sessionId), workspaceId);
    } catch (error) {
      ctx.logger?.warn('workspace-archive: unarchive attach failed: %o', error);
    }
  });
}
