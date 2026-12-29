import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { Problem } from './problem.js'

export const sandboxes = ['read-only', 'workspace-write']

export function inside(parent, child) {
  const path = relative(parent, child)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

export function directory(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0'))
    throw Error('Expected an absolute directory path.')
  const physical = realpathSync.native(path)
  if (!lstatSync(physical).isDirectory()) throw Error('Expected a workspace directory.')
  return physical
}

function forbidden() {
  return new Problem(403, 'Workspace is unavailable or outside the permitted roots.', 'WORKSPACE_DENIED')
}

// The CLI stores physical grants. A replaced directory must never silently
// redirect an existing grant through a new symlink.
export function checkWorkspace(workspace, roots) {
  try {
    const root = roots.find((base) => inside(base, workspace))
    if (root && directory(root) === root && directory(workspace) === workspace) return
  } catch {
    // Do not disclose the existence of paths outside a client's grant.
  }
  throw forbidden()
}

export function policyFor(server, client) {
  const owner = client === 'owner'
  const workspace = client.workspace ?? server.workspace
  checkWorkspace(workspace, server.workspaceRoots)
  const sandbox = owner || client.sandbox === 'workspace-write' ? server.sandbox : 'read-only'
  return { workspace, sandbox, roots: owner ? server.workspaceRoots : [workspace] }
}

export function selectWorkspace(policy, body, prior) {
  let workspace = prior?.workspace ?? policy.workspace
  if (body.workspace !== undefined) {
    const path = body.workspace
    if (!path.trim() || path.includes('\0') || path.split(sep).includes('..') || path.startsWith('~'))
      throw new Problem(400, 'Use an absolute path or a subdirectory without ~ or ..')
    const resolved = resolve(policy.workspace, path)
    if (!policy.roots.some((root) => inside(root, resolved))) throw forbidden()
    try {
      workspace = directory(resolved)
    } catch {
      throw forbidden()
    }
  }
  checkWorkspace(workspace, policy.roots)
  if (prior && workspace !== prior.workspace)
    throw new Problem(409, 'A saved thread cannot change workspaces.', 'WORKSPACE_CONFLICT')
  const sandbox = body.sandbox ?? (prior ? (prior.sandbox ?? 'read-only') : policy.sandbox)
  if (!sandboxes.includes(sandbox)) throw new Problem(400, 'Unsupported sandbox.')
  if (
    sandbox === 'workspace-write' &&
    (policy.sandbox !== sandbox || (prior && prior.sandbox !== sandbox))
  )
    throw new Problem(
      403,
      'Write access requires server and app grants and a writable thread.',
      'SANDBOX_DENIED',
    )
  return { workspace, sandbox }
}
