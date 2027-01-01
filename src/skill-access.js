import { lstatSync, realpathSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { load } from 'js-yaml'
import { Problem } from './problem.js'
import { inside } from './workspaces.js'

function denied() {
  return new Problem(
    403,
    'Skill must be installed as a regular bundle in the run workspace or a supported Codex skill directory.',
    'SKILL_PATH_DENIED',
  )
}

function regularFile(file, max = Infinity) {
  try {
    const stat = lstatSync(file)
    return stat.isFile() && stat.nlink === 1 && stat.size <= max && realpathSync.native(file) === file
  } catch {
    return false
  }
}

// skills/list includes explicit-only skills and does not expose invocation
// policy. Check it before making a bundle readable, even if the CLI omits
// its name from the model's catalog. Skip invalid or redirected metadata.
function allowsImplicit(dir) {
  try {
    const agents = join(dir, 'agents')
    const parent = lstatSync(agents, { throwIfNoEntry: false })
    if (!parent) return true
    if (!parent.isDirectory()) return false
    const file = join(agents, 'openai.yaml')
    if (!lstatSync(file, { throwIfNoEntry: false })) return true
    if (!regularFile(file, 65536)) return false
    const metadata = load(readFileSync(file, 'utf8'))
    if (metadata == null) return true
    if (typeof metadata !== 'object' || Array.isArray(metadata)) return false
    const policy = metadata.policy
    if (policy === undefined) return true
    if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return false
    return policy.allow_implicit_invocation === undefined || policy.allow_implicit_invocation === true
  } catch {
    return false
  }
}

// Only paths from the current worker's enabled skills/list can reach here.
// Never derive a grant from free text, attachment names or app mentions.
export function skillDirectories(input, { workspace, privatePaths, codexHome, home = homedir() }) {
  const reads = new Set()
  const roots = [
    [join(codexHome, 'skills'), 1],
    [join(codexHome, 'skills', '.system'), 1],
    [join(home, '.agents', 'skills'), 1],
    [join(codexHome, 'plugins', 'cache'), 5],
  ]
  for (const item of input) {
    const implicit = item.type === 'implicitSkill'
    if (!implicit && item.type !== 'skill') continue
    const file = item.path
    if (
      typeof file !== 'string' ||
      !isAbsolute(file) ||
      resolve(file) !== file ||
      basename(file) !== 'SKILL.md'
    ) {
      if (implicit) continue
      throw denied()
    }
    const dir = dirname(file)
    const local = inside(workspace, dir)
    const trusted = roots.some(([base, depth]) => {
      if (!inside(base, dir)) return false
      const parts = relative(base, dir).split(sep)
      // Cached plugins have marketplace/plugin/version/skills/bundle.
      return (
        parts.length === depth &&
        parts.every((p) => p && !p.startsWith('.')) &&
        (depth === 1 || parts[3] === 'skills')
      )
    })
    if (
      (!local &&
        (!trusted ||
          /[*?\[\]{}\\\x00-\x1f]/.test(dir) ||
          inside(dir, workspace) ||
          privatePaths.some((path) => inside(dir, path) || inside(path, dir)))) ||
      !regularFile(file)
    ) {
      if (implicit) continue
      throw denied()
    }
    if (!local && (!implicit || allowsImplicit(dir))) reads.add(dir)
  }
  return [...reads]
}
