// PR Radar's worker: runs gh, talks to Notion, reads Claude transcripts, and drives Orca through the host API.
// The panel reaches it with one request, "api" (see the fetch shim in panel/index.html).
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createApi, type Req, type Settings } from './api.ts'

const run = promisify(execFile)

// A GUI-launched Orca may not have Homebrew on PATH, and gh lives there.
for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/Applications/Orca.app/Contents/Resources/bin']) {
  if (!(process.env.PATH ?? '').split(':').includes(dir)) process.env.PATH = `${process.env.PATH ?? ''}:${dir}`
}

const TOKEN = 'notionToken'

export default function activate(orca: OrcaWorkerApi): void {
  const call = (method: string, params?: Record<string, unknown>) => (orca.host.call as any)(method, params ?? {})
  const api = createApi({
    host: call,
    cli: async (args) => {
      try {
        return (await run('orca', args, { maxBuffer: 16 * 1024 * 1024 })).stdout
      } catch (e) {
        const err = e as { code?: string; stdout?: string; stderr?: string }
        if (err.code === 'ENOENT') throw new Error('orca CLI not found on PATH.')
        throw new Error(`orca failed: ${(err.stdout || err.stderr || String(e)).trim().slice(0, 500)}`)
      }
    },
    git: async (dir, args) => {
      try {
        return (await run('git', ['-C', dir, ...args], { maxBuffer: 16 * 1024 * 1024 })).stdout
      } catch (e) {
        const err = e as { stdout?: string; stderr?: string }
        throw new Error(`git ${args[0]} failed: ${(err.stderr || err.stdout || String(e)).trim().slice(0, 300)}`)
      }
    },
    settings: async () => {
      const s = (await call('settings.get')) as { settings?: Partial<Settings> } & Partial<Settings>
      const v = s.settings ?? s
      return {
        engineerName: v.engineerName ?? '',
        viewIds: v.viewIds ?? '',
        project: v.project ?? '',
        agent: v.agent || 'claude',
        repo: v.repo ?? '',
        notionDb: v.notionDb ?? ''
      }
    },
    token: async () => {
      const r = (await call('secrets.get', { key: TOKEN })) as { value?: string | null } | string | null
      return typeof r === 'string' ? r : (r?.value ?? null)
    },
    setToken: async (value) => { await call('secrets.set', { key: TOKEN, value }) },
    saved: async (key) => {
      const r = (await call('secrets.get', { key: `setup.${key}` })) as { value?: string | null } | string | null
      return typeof r === 'string' ? r : (r?.value ?? null)
    },
    save: async (key, value) => { await call('secrets.set', { key: `setup.${key}`, value }) }
  })

  orca.panels.handle('api', (req) => api(req as unknown as Req))
}
