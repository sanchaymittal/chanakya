import fs from 'fs'
import path from 'path'

const GRAPHIFY_DIR = path.resolve('graphify-out')
const REPORT_PATH = path.join(GRAPHIFY_DIR, 'GRAPH_REPORT.md')
const GRAPH_JSON_PATH = path.join(GRAPHIFY_DIR, 'graph.json')

export interface GraphNode {
  id: string
  label: string
  community?: number
  files?: string[]
  [key: string]: unknown
}

export interface GraphData {
  nodes: GraphNode[]
  edges: Array<{ source: string; target: string; [key: string]: unknown }>
}

export interface GraphifySubgraph {
  report: string | null
  relatedNodes: GraphNode[]
  communities: number[]
}

export function loadReport(): string | null {
  if (!fs.existsSync(REPORT_PATH)) return null
  return fs.readFileSync(REPORT_PATH, 'utf8')
}

function loadGraph(): GraphData | null {
  if (!fs.existsSync(GRAPH_JSON_PATH)) return null
  try {
    return JSON.parse(fs.readFileSync(GRAPH_JSON_PATH, 'utf8')) as GraphData
  } catch {
    return null
  }
}

export function querySubgraph(files: string[]): GraphifySubgraph {
  const report = loadReport()
  const graph = loadGraph()

  if (!graph || files.length === 0) {
    return { report, relatedNodes: [], communities: [] }
  }

  const normalizedFiles = files.map(f => path.normalize(f))

  // Find nodes whose files overlap with the requested files
  const relatedNodes = graph.nodes.filter(node => {
    const nodeFiles = (node.files ?? []).map((f: string) => path.normalize(f))
    return normalizedFiles.some(f => nodeFiles.some((nf: string) => nf.includes(f) || f.includes(nf)))
  })

  const communities = [...new Set(relatedNodes.map(n => n.community).filter((c): c is number => c !== undefined))]

  return { report, relatedNodes, communities }
}
