import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

/**
 * All tests route through CHANAKYA_USER_HOME env var to override ~/.claude/agents
 * without needing to spy on os.homedir (which is not redefine-able in CJS vitest env).
 * The loader implementation should check CHANAKYA_USER_HOME first, then os.homedir().
 */

let tmpHome: string

beforeEach(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-tpl-test-'))
  process.env.CHANAKYA_USER_HOME = tmpHome
  vi.resetModules()
})

afterEach(() => {
  fs.rmSync(tmpHome, { recursive: true, force: true })
  delete process.env.CHANAKYA_USER_HOME
  delete process.env.CHANAKYA_HOME
  vi.restoreAllMocks()
})

describe('loadSubagentTemplate — frontmatter parsing', () => {
  it('parses name, model, description from frontmatter and returns body without delimiters', async () => {
    const agentsDir = path.join(tmpHome, '.claude', 'agents')
    fs.mkdirSync(agentsDir, { recursive: true })
    fs.writeFileSync(
      path.join(agentsDir, 'foo.md'),
      '---\nname: foo\ndescription: does foo\nmodel: claude-opus-4\n---\n\nYou are a foo agent.\n'
    )

    const { loadSubagentTemplate } = await import('../../src/runtime/subagent-template-loader')
    const tpl = await loadSubagentTemplate('foo')

    expect(tpl).not.toBeNull()
    expect(tpl!.name).toBe('foo')
    expect(tpl!.description).toBe('does foo')
    expect(tpl!.model).toBe('claude-opus-4')
    expect(tpl!.body).toBe('\nYou are a foo agent.\n')
    expect(tpl!.sourcePath).toContain('foo.md')
  })

  it('returns full file as body when frontmatter is absent; model is undefined', async () => {
    const agentsDir = path.join(tmpHome, '.claude', 'agents')
    fs.mkdirSync(agentsDir, { recursive: true })
    const content = 'You are a bar agent with no frontmatter.\n'
    fs.writeFileSync(path.join(agentsDir, 'bar.md'), content)

    const { loadSubagentTemplate } = await import('../../src/runtime/subagent-template-loader')
    const tpl = await loadSubagentTemplate('bar')

    expect(tpl).not.toBeNull()
    expect(tpl!.body).toBe(content)
    expect(tpl!.model).toBeUndefined()
  })

  it('parses tools as CSV string into array', async () => {
    const agentsDir = path.join(tmpHome, '.claude', 'agents')
    fs.mkdirSync(agentsDir, { recursive: true })
    fs.writeFileSync(
      path.join(agentsDir, 'tooled.md'),
      '---\nname: tooled\ntools: read_file, write_file, bash\n---\n\nBody.\n'
    )

    const { loadSubagentTemplate } = await import('../../src/runtime/subagent-template-loader')
    const tpl = await loadSubagentTemplate('tooled')

    expect(tpl!.tools).toEqual(['read_file', 'write_file', 'bash'])
  })

  it('parses tools as YAML inline list [a, b]', async () => {
    const agentsDir = path.join(tmpHome, '.claude', 'agents')
    fs.mkdirSync(agentsDir, { recursive: true })
    fs.writeFileSync(
      path.join(agentsDir, 'inlined.md'),
      '---\nname: inlined\ntools: [read_file, bash]\n---\n\nBody.\n'
    )

    const { loadSubagentTemplate } = await import('../../src/runtime/subagent-template-loader')
    const tpl = await loadSubagentTemplate('inlined')

    expect(tpl!.tools).toEqual(['read_file', 'bash'])
  })
})

describe('loadSubagentTemplate — path resolution', () => {
  it('returns null when template is absent from all search paths', async () => {
    const { loadSubagentTemplate } = await import('../../src/runtime/subagent-template-loader')
    const tpl = await loadSubagentTemplate('nonexistent-agent-xyz')
    expect(tpl).toBeNull()
  })

  it('project path wins over user path when same template exists in both', async () => {
    // project-local path: ./.claude/agents/shared.md (cwd-relative)
    const origCwd = process.cwd()
    const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-proj-'))
    try {
      const projAgentsDir = path.join(projDir, '.claude', 'agents')
      fs.mkdirSync(projAgentsDir, { recursive: true })
      fs.writeFileSync(
        path.join(projAgentsDir, 'shared.md'),
        '---\nname: shared\nmodel: project-model\n---\nProject body.\n'
      )

      // user path: CHANAKYA_USER_HOME/.claude/agents/shared.md
      const userAgentsDir = path.join(tmpHome, '.claude', 'agents')
      fs.mkdirSync(userAgentsDir, { recursive: true })
      fs.writeFileSync(
        path.join(userAgentsDir, 'shared.md'),
        '---\nname: shared\nmodel: user-model\n---\nUser body.\n'
      )

      process.chdir(projDir)
      const { loadSubagentTemplate } = await import('../../src/runtime/subagent-template-loader')
      const tpl = await loadSubagentTemplate('shared')
      expect(tpl!.model).toBe('project-model')
    } finally {
      process.chdir(origCwd)
      fs.rmSync(projDir, { recursive: true, force: true })
    }
  })

  it('resolves override path from ~/.chanakya/subagent-paths.json via CHANAKYA_HOME with {name} interpolation', async () => {
    const chanakyaHome = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-home-'))
    process.env.CHANAKYA_HOME = chanakyaHome

    const customDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-custom-'))
    try {
      fs.writeFileSync(
        path.join(customDir, 'myagent.md'),
        '---\nname: myagent\nmodel: custom-model\n---\nCustom agent body.\n'
      )

      const overridePaths = { paths: [path.join(customDir, '{name}.md')] }
      fs.writeFileSync(
        path.join(chanakyaHome, 'subagent-paths.json'),
        JSON.stringify(overridePaths)
      )

      const { loadSubagentTemplate } = await import('../../src/runtime/subagent-template-loader')
      const tpl = await loadSubagentTemplate('myagent')

      expect(tpl).not.toBeNull()
      expect(tpl!.model).toBe('custom-model')
      expect(tpl!.body).toContain('Custom agent body.')
    } finally {
      fs.rmSync(chanakyaHome, { recursive: true, force: true })
      fs.rmSync(customDir, { recursive: true, force: true })
    }
  })

  it('silently falls back to defaults when subagent-paths.json contains invalid JSON', async () => {
    const chanakyaHome = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-home-bad-'))
    process.env.CHANAKYA_HOME = chanakyaHome
    try {
      fs.writeFileSync(path.join(chanakyaHome, 'subagent-paths.json'), '{ not valid json')

      // Create a template in the user default path so fallback works
      const agentsDir = path.join(tmpHome, '.claude', 'agents')
      fs.mkdirSync(agentsDir, { recursive: true })
      fs.writeFileSync(path.join(agentsDir, 'fallback.md'), 'Fallback body.\n')

      const { loadSubagentTemplate } = await import('../../src/runtime/subagent-template-loader')
      const tpl = await loadSubagentTemplate('fallback')
      expect(tpl).not.toBeNull()
      expect(tpl!.body).toBe('Fallback body.\n')
    } finally {
      fs.rmSync(chanakyaHome, { recursive: true, force: true })
    }
  })
})
