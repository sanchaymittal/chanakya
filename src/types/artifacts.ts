export interface WorkOutput {
  status: 'success' | 'failure' | 'partial'
  diff?: string
  summary: string
  artifacts: string[]
}
