// contextIsolation is off: this runs in the page's world and exposes a small host API.
import { ipcRenderer, webFrame, webUtils } from 'electron'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import * as http from 'node:http'
import * as https from 'node:https'
import type { AppInfo, CheckResult, InstallResult, UpdateInfo, UpdateProgress } from '../main/updater'
import type { InstalledPack, PackInfo, PackProgress, PackResult, PackSpec } from '../main/packs'

/** One HTTP request outside the page (no CORS), with progress. */
function transfer(method: 'GET' | 'PUT', url: string, body: Uint8Array | null, max: number, onProgress?: (bytes: number) => void): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http
    const req = lib.request(url, { method, headers: body ? { 'Content-Length': body.byteLength } : {}, timeout: 30_000 }, (res) => {
      const parts: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > max) return req.destroy(new Error('The file is too large'))
        parts.push(c)
        if (!body) onProgress?.(size)
      })
      res.on('error', reject)
      res.on('end', () => {
        const status = res.statusCode ?? 0
        if (status >= 200 && status < 300 && res.complete) resolve(new Uint8Array(Buffer.concat(parts)))
        else reject(new Error(`${method === 'PUT' ? 'Upload' : 'Download'} failed (${status})`))
      })
    })
    req.on('timeout', () => req.destroy(new Error('The connection timed out')))
    req.on('error', reject)
    if (!body) return void req.end()
    const CHUNK = 256 * 1024
    let at = 0
    const write = (): void => {
      while (at < body.byteLength) {
        const next = Math.min(body.byteLength, at + CHUNK)
        const more = req.write(body.subarray(at, next))
        at = next
        onProgress?.(at)
        if (!more) return void req.once('drain', write)
      }
      req.end()
    }
    write()
  })
}

const host = {
  isElectron: true as const,
  platform: process.platform,
  window: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('win:toggleMaximize'),
    close: () => ipcRenderer.invoke('win:close'),
    /** Close without asking again (after the unsaved-changes prompt). */
    forceClose: () => ipcRenderer.invoke('win:forceClose'),
    /** The user asked to close the window (title bar, Alt+F4, quit): answer with forceClose() or ignore. */
    onCloseRequest: (cb: () => void) => {
      const h = () => cb()
      ipcRenderer.on('win:closeRequest', h)
      return () => {
        ipcRenderer.off('win:closeRequest', h)
      }
    },
    isMaximized: () => ipcRenderer.invoke('win:isMaximized') as Promise<boolean>,
    setTitle: (t: string) => ipcRenderer.invoke('win:setTitle', t),
    nativeHandle: () => ipcRenderer.invoke('win:nativeHandle') as Promise<number | undefined>,
    onState: (cb: (s: { maximized: boolean }) => void) => {
      const h = (_: unknown, s: { maximized: boolean }) => cb(s)
      ipcRenderer.on('win:state', h)
      return () => {
        ipcRenderer.off('win:state', h)
      }
    }
  },
  /** Page zoom of the whole UI (Ctrl + / Ctrl - / Ctrl 0); the window is frameless with no app menu. */
  zoom: {
    get: () => webFrame.getZoomFactor(),
    set: (factor: number) => webFrame.setZoomFactor(factor)
  },
  dialog: {
    open: (opts: Electron.OpenDialogOptions) => ipcRenderer.invoke('dialog:open', opts) as Promise<Electron.OpenDialogReturnValue>,
    save: (opts: Electron.SaveDialogOptions) => ipcRenderer.invoke('dialog:save', opts) as Promise<Electron.SaveDialogReturnValue>
  },
  shell: {
    /** Open the OS file manager with this file or folder selected. */
    showItem: (path: string) => ipcRenderer.invoke('shell:showItem', path) as Promise<void>,
    /** Move a file or folder to the OS trash (recoverable). */
    trash: (path: string) => ipcRenderer.invoke('shell:trash', path) as Promise<void>
  },
  /** Absolute path of a File dropped from the OS (File.path was removed from Electron). */
  pathForFile: (f: File) => webUtils.getPathForFile(f),
  paths: () => ipcRenderer.invoke('app:paths') as Promise<Record<string, string>>,
  /** Live collaboration: audio files to and from the cloud bucket (presigned URLs). */
  net: {
    put: async (url: string, data: Uint8Array, onProgress?: (bytes: number) => void): Promise<void> => {
      await transfer('PUT', url, data, 1 << 20, onProgress)
    },
    get: (url: string, max: number, onProgress?: (bytes: number) => void): Promise<Uint8Array> => transfer('GET', url, null, max, onProgress)
  },
  fs,
  fsp,
  path,
  os,
  /** System facts for the dependency checks (system/deps.ts). */
  system: {
    env: (name: string): string | undefined => process.env[name],
    info: () => ipcRenderer.invoke('app:info') as Promise<AppInfo>
  },
  /** GitHub-releases updater (main/updater.ts). */
  updater: {
    check: () => ipcRenderer.invoke('update:check') as Promise<CheckResult>,
    last: () => ipcRenderer.invoke('update:last') as Promise<CheckResult | null>,
    install: () => ipcRenderer.invoke('update:install') as Promise<InstallResult>,
    restart: () => ipcRenderer.invoke('update:restart') as Promise<void>,
    openRelease: (url: string) => ipcRenderer.invoke('update:openRelease', url) as Promise<void>,
    onAvailable: (cb: (info: UpdateInfo) => void) => {
      const h = (_: unknown, info: UpdateInfo) => cb(info)
      ipcRenderer.on('update:available', h)
      return () => {
        ipcRenderer.off('update:available', h)
      }
    },
    onProgress: (cb: (p: UpdateProgress) => void) => {
      const h = (_: unknown, p: UpdateProgress) => cb(p)
      ipcRenderer.on('update:progress', h)
      return () => {
        ipcRenderer.off('update:progress', h)
      }
    }
  },
  /** Downloadable content packs (main/packs.ts). */
  packs: {
    info: () => ipcRenderer.invoke('packs:info') as Promise<PackInfo>,
    installed: (id: string) => ipcRenderer.invoke('packs:installed', id) as Promise<InstalledPack | null>,
    install: (spec: PackSpec) => ipcRenderer.invoke('packs:install', spec) as Promise<PackResult>,
    cancel: (id: string) => ipcRenderer.invoke('packs:cancel', id) as Promise<boolean>,
    remove: (id: string) => ipcRenderer.invoke('packs:remove', id) as Promise<boolean>,
    onProgress: (cb: (p: PackProgress) => void) => {
      const h = (_: unknown, p: PackProgress) => cb(p)
      ipcRenderer.on('packs:progress', h)
      return () => {
        ipcRenderer.off('packs:progress', h)
      }
    }
  }
}

;(globalThis as unknown as { arkaneHost: typeof host }).arkaneHost = host
export type ArkaneHost = typeof host
