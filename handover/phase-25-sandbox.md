phase: 25
status: planned
title: Sandbox / Environment (Docker)
updated: 2026-04-15

## Goal

Pluggable execution environments for agent runs. Today = git worktree (local). Add Docker sandbox (isolated container per run). Maps to Anthropic MA "Environment" concept. Potential bundled offering for Clickclaw.

## Anthropic MA mapping

| Anthropic | Chanakya |
|-----------|---------|
| Environment (container template) | `chanakya env create` |
| Pre-installed packages | Dockerfile or image name |
| Network access rules | Docker network flags |
| Mounted files | Volume mounts |
| `provision({resources})` | `chanakya env provision <envId>` |

## DeerFlow inspiration

DeerFlow harness has 3 sandbox modes (from graph analysis):
- LocalSandbox: runs directly on host
- AioSandbox (Docker): isolated container
- K8s provisioner: pod per run

DeerFlow key patterns to adopt:
- Virtual paths (`/mnt/user-data`, `/mnt/workspace`) — agent sees stable paths regardless of host layout
- Path traversal protection (`SandboxRuntimeError`, `PathTraversalError`)
- Sandbox audit middleware — log all file/shell ops for replay

## Chanakya sandbox design

```ts
interface Environment {
  id: string
  name: string
  type: 'local' | 'docker' | 'worktree'  // worktree = today's default
  image?: string          // Docker image
  volumes?: VolumeMount[]
  network?: 'none' | 'host' | 'bridge'
  workDir: string         // virtual workspace path
}
```

## CLI

```
chanakya env create --name python-sandbox --type docker --image python:3.12
chanakya env list
chanakya env provision <envId>   # start container
chanakya run "task" --env <envId>
```

## Clickclaw bundling note

Sandbox is the infrastructure layer that makes Chanakya safe for multi-tenant use. Clickclaw could offer:
- Pre-configured environments (node-sandbox, python-sandbox)
- Per-user isolation (each user gets own container)
- Resource limits (CPU/RAM per run)

## Tasks

1. `Environment` model + SQLite table
2. `chanakya env` CLI (create/list/provision/destroy)
3. `LocalSandbox` adapter (wraps current worktree logic)
4. `DockerSandbox` adapter (spawn container, run agent inside)
5. Virtual path mapping (agent sees `/mnt/workspace`, host sees actual path)
6. `--env` flag on `chanakya run`
7. Path traversal guard
