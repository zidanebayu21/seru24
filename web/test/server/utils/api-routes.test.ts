import { readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { API_ROUTES, BODY_RULES, matchApiRoute } from '../../../server/utils/api-routes'

const API_DIR = path.resolve(__dirname, '../../../server/api')
const SAMPLE_ID = '0b6f5c8e-2a7d-4c1e-9f3a-5d8b7e6a4c21'

/** Semua file rute di server/api menjadi [path contoh, METODE]. */
const routeFiles = (dir: string, prefix = '/api'): Array<[string, string]> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      const segment = entry.name.startsWith('[') ? SAMPLE_ID : entry.name
      return routeFiles(path.join(dir, entry.name), `${prefix}/${segment}`)
    }
    const [name, method] = entry.name.split('.')
    return [[`${prefix}/${name}`, method!.toUpperCase()]]
  })

describe('api-routes', () => {
  it('setiap file di server/api terdaftar dengan metode yang sama (rute baru tidak lupa didaftarkan)', () => {
    const files = routeFiles(API_DIR)
    expect(files.length).toBe(API_ROUTES.length)
    for (const [pathname, method] of files) {
      expect(matchApiRoute(pathname, method), `${method} ${pathname}`).toMatchObject({ kind: 'ok' })
    }
  })

  it('HEAD diperlakukan sebagai GET dan metode salah menghasilkan daftar Allow', () => {
    expect(matchApiRoute('/api/crypto/public-key', 'HEAD')).toMatchObject({ kind: 'ok' })
    expect(matchApiRoute('/api/auth/login', 'GET')).toEqual({ kind: 'method', allow: 'POST' })
    expect(matchApiRoute(`/api/files/${SAMPLE_ID}/chunk`, 'DELETE')).toEqual({ kind: 'method', allow: 'GET, HEAD, PUT' })
    expect(matchApiRoute('/api/auth/login', 'TRACE')).toMatchObject({ kind: 'method' })
  })

  it('path tidak dikenal atau id bukan UUID tidak cocok', () => {
    expect(matchApiRoute('/api/admin', 'GET')).toEqual({ kind: 'missing' })
    expect(matchApiRoute('/api/files/../chunk/chunk', 'GET')).toEqual({ kind: 'missing' })
    expect(matchApiRoute('/api/auth/login/', 'POST')).toEqual({ kind: 'missing' })
  })

  it('rute envelope punya daftar field, rute lain tidak', () => {
    for (const route of API_ROUTES) {
      expect(Boolean(route.fields), route.path.source).toBe(route.body === 'envelope')
    }
    expect(BODY_RULES.binary.contentType).toBe('application/octet-stream')
  })
})
