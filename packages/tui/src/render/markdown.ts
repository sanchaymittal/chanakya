/**
 * Lightweight markdown parser for cnkcli assistant message rendering.
 * No external dependencies. Handles bold, italic, inline code, fenced
 * code blocks, and bullet lists. Non-greedy matching. Gracefully falls
 * back to plain text for unparseable content — never throws.
 */

export interface MdNode {
  type: 'text' | 'bold' | 'italic' | 'code' | 'codeblock' | 'bullet' | 'header' | 'numbered'
  content: string
  level?: number    // for header: 1=h1, 2=h2
  number?: string   // for numbered: literal digit prefix
}

/**
 * Parse inline styles within a single line of text.
 * Handles: **bold**, *italic*, `inline code`.
 * Returns array of MdNode representing the styled segments.
 */
function parseInline(line: string): MdNode[] {
  const nodes: MdNode[] = []
  // Combined regex: matches **bold**, *italic*, `code`
  // Order: longer patterns first to avoid ** being matched as two *
  const pattern = /(\*\*(.+?)\*\*|\*(.+?)\*|`(.+?)`)/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = pattern.exec(line)) !== null) {
    const [full, , boldContent, italicContent, codeContent] = match
    const start = match.index

    // Push any plain text before this match
    if (start > lastIndex) {
      nodes.push({ type: 'text', content: line.slice(lastIndex, start) })
    }

    if (boldContent !== undefined) {
      nodes.push({ type: 'bold', content: boldContent })
    } else if (italicContent !== undefined) {
      nodes.push({ type: 'italic', content: italicContent })
    } else if (codeContent !== undefined) {
      nodes.push({ type: 'code', content: codeContent })
    } else {
      // Fallback: treat entire match as plain text
      nodes.push({ type: 'text', content: full })
    }

    lastIndex = start + full.length
  }

  // Remaining plain text after last match
  if (lastIndex < line.length) {
    nodes.push({ type: 'text', content: line.slice(lastIndex) })
  }

  return nodes.length > 0 ? nodes : [{ type: 'text', content: line }]
}

/**
 * Parse markdown input into a flat array of MdNode.
 *
 * Pass 1: detect fenced code blocks (```...```) spanning multiple lines.
 * Pass 2: line-by-line for bullets and inline styles.
 * Non-greedy; accepts simple cases only. Unclosed fences → plain text.
 */
export function parseMarkdown(input: string): MdNode[] {
  if (!input || input.trim().length === 0) {
    return [{ type: 'text', content: input }]
  }

  const nodes: MdNode[] = []

  // Split input into segments: code-fenced blocks vs everything else.
  // Pattern: ``` optionally followed by lang identifier, then content, then ```
  const fencePattern = /```[^\n]*\n([\s\S]*?)```/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = fencePattern.exec(input)) !== null) {
    const [full, codeContent] = match
    const start = match.index

    // Process text before this code block
    if (start > lastIndex) {
      const before = input.slice(lastIndex, start)
      nodes.push(...parseLines(before))
    }

    // Code block content (preserve internal newlines, trim trailing newline)
    nodes.push({ type: 'codeblock', content: codeContent.replace(/\n$/, '') })
    lastIndex = start + full.length
  }

  // Process remaining text after last code block
  if (lastIndex < input.length) {
    const rest = input.slice(lastIndex)
    nodes.push(...parseLines(rest))
  }

  return nodes.length > 0 ? nodes : [{ type: 'text', content: input }]
}

/**
 * Parse non-fenced text line-by-line for bullets and inline styles.
 */
function parseLines(text: string): MdNode[] {
  const nodes: MdNode[] = []
  const lines = text.split('\n')

  for (const line of lines) {
    // Skip completely empty lines — don't add text nodes for them
    if (line.trim().length === 0) {
      if (line.length > 0) {
        // Has whitespace only — still emit as text to preserve spacing
        nodes.push({ type: 'text', content: line })
      }
      continue
    }

    // Header: ^#+ <space> rest
    const headerMatch = /^(#+)\s+(.+)$/.exec(line)
    if (headerMatch) {
      nodes.push({ type: 'header', content: headerMatch[2], level: headerMatch[1].length })
      continue
    }
    // Numbered: ^<indent>?<digits>. <space> rest
    const numberedMatch = /^(\s*)(\d+)\.\s+(.+)$/.exec(line)
    if (numberedMatch) {
      nodes.push({ type: 'numbered', content: numberedMatch[3], number: numberedMatch[2] })
      continue
    }

    // Bullet: line starting with - or * followed by space.
    // Inline styles INSIDE bullets are emitted as raw text (v1 limitation).
    // Renderer renders the content verbatim — **bold** in a bullet shows as literal "**bold**".
    // If inline-in-bullet styling is needed later, extend MdNode with children[].
    const bulletMatch = /^(\s*[-*])\s+(.+)$/.exec(line)
    if (bulletMatch) {
      nodes.push({ type: 'bullet', content: bulletMatch[2] })
      continue
    }

    // Regular line: parse inline styles
    const inlineNodes = parseInline(line)
    nodes.push(...inlineNodes)
  }

  return nodes
}
