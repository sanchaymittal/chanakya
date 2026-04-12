import { z } from 'zod'

export const CapabilityPackSchema = z.object({
  tools: z.array(z.string()),
  skills: z.array(z.string()),
  constraints: z.object({
    tokenBudget: z.number().int().positive(),
    costBudget: z.number().nonnegative(),
    allowedPaths: z.array(z.string()),
  }),
})

export const TaskSpecSchema = z.object({
  id: z.string().uuid(),
  intent: z.string().min(1),
  files: z.array(z.string()),
  dependencies: z.array(z.string()),
  acceptanceCriteria: z.array(z.string()),
  branch: z.string().min(1),
  capabilityPack: CapabilityPackSchema,
})

export const ContextPacketSchema = z.object({
  graphifySubgraph: z.record(z.string(), z.unknown()),
  mempalaceContext: z.array(z.record(z.string(), z.unknown())),
  constraints: z.record(z.string(), z.unknown()),
  tokenBudget: z.number().int().positive(),
})

export const WorkOutputSchema = z.object({
  status: z.enum(['success', 'failure', 'partial']),
  diff: z.string().optional(),
  summary: z.string(),
  artifacts: z.array(z.string()),
})

export const ReviewPacketSchema = z.object({
  pass: z.boolean(),
  issues: z.array(z.string()),
  suggestions: z.array(z.string()),
})

export const LearningPacketSchema = z.object({
  summary: z.string(),
  mistakes: z.array(z.string()),
  optimizations: z.array(z.string()),
  patterns: z.array(z.string()),
})

export const RunStateSchema = z.enum([
  'queued',
  'planning',
  'decomposed',
  'scheduled',
  'context_built',
  'executing',
  'reviewing',
  'approved',
  'merged',
  'learning',
  'completed',
  'failed',
  'retrying',
])
