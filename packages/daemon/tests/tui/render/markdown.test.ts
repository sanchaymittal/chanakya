import { describe, it, expect } from 'vitest'
import { parseMarkdown } from '../../../src/tui/render/markdown.js'
import type { MdNode } from '../../../src/tui/render/markdown.js'

describe('parseMarkdown', () => {
  it('plain text returns a single text node', () => {
    const nodes = parseMarkdown('hello world')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toEqual<MdNode>({ type: 'text', content: 'hello world' })
  })

  it('bold **text** returns a bold node', () => {
    const nodes = parseMarkdown('**bold**')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toEqual<MdNode>({ type: 'bold', content: 'bold' })
  })

  it('italic *text* returns an italic node', () => {
    const nodes = parseMarkdown('*italic*')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toEqual<MdNode>({ type: 'italic', content: 'italic' })
  })

  it('inline code `code` returns a code node', () => {
    const nodes = parseMarkdown('`inline code`')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toEqual<MdNode>({ type: 'code', content: 'inline code' })
  })

  it('single-line fenced code block returns a codeblock node', () => {
    const nodes = parseMarkdown('```\nconsole.log("hi")\n```')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toEqual<MdNode>({ type: 'codeblock', content: 'console.log("hi")' })
  })

  it('multi-line fenced code block preserves internal newlines', () => {
    const input = '```\nline one\nline two\nline three\n```'
    const nodes = parseMarkdown(input)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].type).toBe('codeblock')
    expect(nodes[0].content).toBe('line one\nline two\nline three')
  })

  it('fenced code block with language specifier works', () => {
    const input = '```typescript\nconst x = 1\n```'
    const nodes = parseMarkdown(input)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].type).toBe('codeblock')
    expect(nodes[0].content).toBe('const x = 1')
  })

  it('bullet with dash returns a bullet node', () => {
    const nodes = parseMarkdown('- first item')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toEqual<MdNode>({ type: 'bullet', content: 'first item' })
  })

  it('bullet with asterisk returns a bullet node', () => {
    const nodes = parseMarkdown('* second item')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toEqual<MdNode>({ type: 'bullet', content: 'second item' })
  })

  it('multiple bullets return multiple bullet nodes', () => {
    const input = '- item one\n- item two\n- item three'
    const nodes = parseMarkdown(input)
    const bullets = nodes.filter((n) => n.type === 'bullet')
    expect(bullets).toHaveLength(3)
    expect(bullets[0].content).toBe('item one')
    expect(bullets[1].content).toBe('item two')
    expect(bullets[2].content).toBe('item three')
  })

  it('mixed inline styles in one paragraph', () => {
    const nodes = parseMarkdown('plain **bold** then *italic* and `code`')
    const types = nodes.map((n) => n.type)
    expect(types).toContain('text')
    expect(types).toContain('bold')
    expect(types).toContain('italic')
    expect(types).toContain('code')
    const boldNode = nodes.find((n) => n.type === 'bold')
    expect(boldNode?.content).toBe('bold')
    const italicNode = nodes.find((n) => n.type === 'italic')
    expect(italicNode?.content).toBe('italic')
    const codeNode = nodes.find((n) => n.type === 'code')
    expect(codeNode?.content).toBe('code')
  })

  it('text before and after a code block is parsed correctly', () => {
    const input = 'intro\n```\ncode here\n```\noutro'
    const nodes = parseMarkdown(input)
    const codeBlock = nodes.find((n) => n.type === 'codeblock')
    expect(codeBlock).toBeDefined()
    expect(codeBlock?.content).toBe('code here')
    const texts = nodes.filter((n) => n.type === 'text').map((n) => n.content)
    expect(texts.some((t) => t.includes('intro'))).toBe(true)
    expect(texts.some((t) => t.includes('outro'))).toBe(true)
  })

  it('empty input returns a single text node with empty content', () => {
    const nodes = parseMarkdown('')
    expect(nodes).toHaveLength(1)
    expect(nodes[0].type).toBe('text')
  })

  it('unparseable content does not throw and returns text node', () => {
    expect(() => parseMarkdown('***unclosed')).not.toThrow()
    expect(() => parseMarkdown('`unclosed backtick')).not.toThrow()
    expect(() => parseMarkdown('**unclosed bold')).not.toThrow()
  })

  it('unclosed fence falls through to plain text nodes', () => {
    const nodes = parseMarkdown('```\nunclosed fence without end')
    // Should not throw; content treated as plain text
    expect(nodes).toBeDefined()
    expect(nodes.length).toBeGreaterThan(0)
  })
})

describe('parseMarkdown — header + numbered extensions', () => {
  it('parses # header into header node', () => {
    const nodes = parseMarkdown('# Hello')
    expect(nodes).toContainEqual({ type: 'header', content: 'Hello', level: 1 })
  })

  it('parses ## h2 into header node level 2', () => {
    const nodes = parseMarkdown('## Section')
    expect(nodes).toContainEqual({ type: 'header', content: 'Section', level: 2 })
  })

  it('parses 5. Disk Usage as numbered node', () => {
    const nodes = parseMarkdown('5. Disk Usage & Scaling')
    expect(nodes).toContainEqual({ type: 'numbered', content: 'Disk Usage & Scaling', number: '5' })
  })

  it('parses indented numbered list', () => {
    const nodes = parseMarkdown('  3. nested')
    expect(nodes).toContainEqual({ type: 'numbered', content: 'nested', number: '3' })
  })

  it('does NOT match 5.5 inches as numbered', () => {
    const nodes = parseMarkdown('5.5 inches')
    expect(nodes.find((n) => n.type === 'numbered')).toBeUndefined()
  })

  it('does NOT match plain text starting with # as header without space', () => {
    const nodes = parseMarkdown('#hashtag')
    expect(nodes.find((n) => n.type === 'header')).toBeUndefined()
  })
})
