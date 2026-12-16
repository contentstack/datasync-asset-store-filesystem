// Tests for the library audit fixes (A1 to A3). The HTTP client (undici) is
// replaced by a jest mock. No network, no server.
const fs = require('fs')
const path = require('path')
const { Readable } = require('stream')

jest.mock('undici', () => ({ request: jest.fn() }))

const BASE = '_audit_test_contents'
const baseAbs = path.resolve(BASE)
const escapeFile = path.resolve('audit-escape-test.txt')

let undici
let store
let assetStore

const okResp = (text, headers = {}) => ({
  statusCode: 200,
  headers,
  body: Readable.from([Buffer.from(text)]),
})
const resetResp = (partial = 'abc') => {
  const body = new Readable({ read() {} })
  body.push(Buffer.from(partial))
  setImmediate(() => body.destroy(new Error('ECONNRESET')))
  return { statusCode: 200, headers: {}, body }
}
const asset = (extra = {}) => Object.assign({
  uid: 'blt1', locale: 'en-us', filename: 'a.png',
  url: 'https://assets.contentstack.io/v3/assets/key/dl1/a.png',
}, extra)

const files = (dir) => {
  const out = []
  if (!fs.existsSync(dir)) return out
  fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const p = path.join(dir, e.name)
    e.isDirectory() ? out.push(...files(p)) : out.push(p)
  })
  return out
}

async function setup(assetStoreCfg = {}) {
  jest.resetModules()
  undici = require('undici')
  store = require('../dist')
  assetStore = await store.start({
    contentstack: {},
    assetStore: Object.assign({ baseDir: BASE, downloadRetryDelay: 1 }, assetStoreCfg),
  })
}

afterEach(() => {
  fs.rmSync(baseAbs, { recursive: true, force: true })
  fs.rmSync(escapeFile, { force: true })
})

const settle = (p, ms = 800) => Promise.race([
  p.then(() => 'resolved', () => 'rejected'),
  new Promise((r) => setTimeout(() => r('hung'), ms)),
])

describe('A1 download is atomic, with timeout and bounded retry', () => {
  test('success writes the final file and leaves no temp file', async () => {
    await setup()
    undici.request.mockResolvedValue(okResp('hello'))
    await assetStore.download(asset())
    const list = files(baseAbs)
    expect(list).toHaveLength(1)
    expect(fs.readFileSync(list[0], 'utf8')).toBe('hello')
    expect(list[0].endsWith('a.png')).toBe(true)
  })

  test('reset mid stream rejects and leaves no partial file', async () => {
    await setup({ downloadRetries: 0 })
    undici.request.mockImplementation(async () => resetResp())
    expect(await settle(assetStore.download(asset()))).toBe('rejected')
    expect(files(baseAbs)).toEqual([])
  })

  test('a reset is retried and the second try succeeds', async () => {
    await setup({ downloadRetries: 2 })
    undici.request
      .mockImplementationOnce(async () => resetResp())
      .mockImplementation(async () => okResp('full'))
    await assetStore.download(asset())
    expect(undici.request).toHaveBeenCalledTimes(2)
    const list = files(baseAbs)
    expect(list).toHaveLength(1)
    expect(fs.readFileSync(list[0], 'utf8')).toBe('full')
  })

  test('retries are bounded', async () => {
    await setup({ downloadRetries: 2 })
    undici.request.mockImplementation(async () => resetResp())
    expect(await settle(assetStore.download(asset()))).toBe('rejected')
    expect(undici.request).toHaveBeenCalledTimes(3)
    expect(files(baseAbs)).toEqual([])
  })

  test('a 404 is not retried, a 503 is', async () => {
    await setup({ downloadRetries: 2 })
    undici.request.mockResolvedValue({ statusCode: 404, headers: {}, body: Readable.from([]) })
    const err = await assetStore.download(asset()).then(() => null, (e) => e)
    expect(typeof err).toBe('string')
    expect(undici.request).toHaveBeenCalledTimes(1)
    undici.request.mockReset()
    undici.request.mockImplementation(async () => ({ statusCode: 503, headers: {}, body: Readable.from([]) }))
    const err503 = await assetStore.download(asset()).then(() => null, (e) => e)
    expect(typeof err503).toBe('string')
    expect(undici.request).toHaveBeenCalledTimes(3)
  })

  test('a 302 is final and not retried', async () => {
    await setup({ downloadRetries: 2 })
    undici.request.mockResolvedValue({ statusCode: 302, headers: {}, body: Readable.from([]) })
    expect(await settle(assetStore.download(asset()))).toBe('rejected')
    expect(undici.request).toHaveBeenCalledTimes(1)
  })

  test('a file side error (rename onto a directory) is not retried and leaves no temp file', async () => {
    await setup({ downloadRetries: 2 })
    fs.mkdirSync(path.join(baseAbs, 'en-us', 'assets', 'blt1', 'a.png'), { recursive: true })
    undici.request.mockImplementation(async () => okResp('x'))
    expect(await settle(assetStore.download(asset()))).toBe('rejected')
    expect(undici.request).toHaveBeenCalledTimes(1)
    expect(files(baseAbs).filter((f) => f.endsWith('.part'))).toEqual([])
  })

  test('timeout option reaches the http client', async () => {
    await setup({ downloadTimeout: 1234 })
    undici.request.mockResolvedValue(okResp('x'))
    await assetStore.download(asset())
    const opts = undici.request.mock.calls[0][1]
    expect(opts).toBeDefined()
    expect(opts.headersTimeout).toBe(1234)
    expect(opts.bodyTimeout).toBe(1234)
  })

  test('default timeout is set', async () => {
    await setup()
    undici.request.mockResolvedValue(okResp('x'))
    await assetStore.download(asset())
    const opts = undici.request.mock.calls[0][1]
    expect(opts.headersTimeout).toBe(300000)
  })
})

describe('A2 path traversal', () => {
  test('content-disposition file name is reduced to a base name', async () => {
    await setup()
    const hdr = { 'content-disposition': 'attachment; filename=../../../../audit-escape-test.txt' }
    undici.request.mockResolvedValue(okResp('evil', hdr))
    await settle(assetStore.download(asset({ download_id: 'dl1' })))
    expect(fs.existsSync(escapeFile)).toBe(false)
    const list = files(baseAbs)
    expect(list).toHaveLength(1)
    expect(path.basename(list[0])).toBe('audit-escape-test.txt')
  })

  test('encoded traversal in the header is also reduced', async () => {
    await setup()
    const hdr = { 'content-disposition': 'attachment; filename=..%2F..%2F..%2F..%2Faudit-escape-test.txt' }
    undici.request.mockResolvedValue(okResp('evil', hdr))
    await settle(assetStore.download(asset({ download_id: 'dl1' })))
    expect(fs.existsSync(escapeFile)).toBe(false)
  })

  test('a locale that escapes the base directory is rejected', async () => {
    await setup()
    undici.request.mockResolvedValue(okResp('evil'))
    const r = await settle(assetStore.download(asset({ locale: '../../../audit-x', uid: 'u' })))
    expect(r).toBe('rejected')
    expect(files(baseAbs)).toEqual([])
    expect(fs.existsSync(path.resolve('..', 'audit-x'))).toBe(false)
  })

  test('a path error is found before any request and is not retried', async () => {
    await setup({ downloadRetries: 2 })
    undici.request.mockResolvedValue(okResp('x'))
    expect(await settle(assetStore.download(asset({ locale: '../../../audit-x' })))).toBe('rejected')
    expect(undici.request).not.toHaveBeenCalled()
  })

  test('S1: delete with uid ".." does not remove the locale folder', async () => {
    await setup()
    const sentinel = path.join(baseAbs, 'en-us', 'assets', 'other', 'keep.png')
    fs.mkdirSync(path.dirname(sentinel), { recursive: true })
    fs.writeFileSync(sentinel, 'k')
    expect(await settle(assetStore.delete([asset({ uid: '..' })]))).toBe('rejected')
    expect(fs.existsSync(sentinel)).toBe(true)
  })

  test('S1: unpublish with a traversing item filename is rejected', async () => {
    await setup()
    const sentinel = path.join(baseAbs, 'en-us', 'data', 'blog.json')
    fs.mkdirSync(path.dirname(sentinel), { recursive: true })
    fs.writeFileSync(sentinel, '[]')
    expect(await settle(assetStore.unpublish(asset({ uid: 'u1', filename: '../../data/blog.json' })))).toBe('rejected')
    expect(fs.existsSync(sentinel)).toBe(true)
  })

  test('S1: download with uid "../data" does not overwrite a sibling file', async () => {
    await setup()
    const sentinel = path.join(baseAbs, 'en-us', 'data', 'blog.json')
    fs.mkdirSync(path.dirname(sentinel), { recursive: true })
    fs.writeFileSync(sentinel, 'original')
    undici.request.mockResolvedValue(okResp('evil'))
    expect(await settle(assetStore.download(asset({ uid: '../data', filename: 'blog.json' })))).toBe('rejected')
    expect(fs.readFileSync(sentinel, 'utf8')).toBe('original')
  })

  test('S1: download with item filename "../../data/blog.json" is rejected', async () => {
    await setup()
    const sentinel = path.join(baseAbs, 'en-us', 'data', 'blog.json')
    fs.mkdirSync(path.dirname(sentinel), { recursive: true })
    fs.writeFileSync(sentinel, 'original')
    undici.request.mockResolvedValue(okResp('evil'))
    expect(await settle(assetStore.download(asset({ filename: '../../data/blog.json' })))).toBe('rejected')
    expect(fs.readFileSync(sentinel, 'utf8')).toBe('original')
  })

  const badParts = ['..', '.', 'a/b', 'a\\b', 'a\u0000b', '/abs', 'C:\\x', '']
  badParts.forEach((v) => {
    test(`S1: uid ${JSON.stringify(v)} is rejected on download, unpublish and delete`, async () => {
      await setup()
      undici.request.mockResolvedValue(okResp('x'))
      expect(await settle(assetStore.download(asset({ uid: v })))).toBe('rejected')
      expect(await settle(assetStore.unpublish(asset({ uid: v })))).toBe('rejected')
      expect(await settle(assetStore.delete([asset({ uid: v })]))).toBe('rejected')
      expect(files(baseAbs)).toEqual([])
    })
  })

  test('S1: a file name with two dots inside is fine', async () => {
    await setup()
    undici.request.mockResolvedValue(okResp('x'))
    await assetStore.download(asset({ filename: 'photo..final.png' }))
    expect(files(baseAbs).map((f) => path.basename(f))).toEqual(['photo..final.png'])
  })

  const hdrNames = {
    'windows separators': 'attachment; filename=..\\..\\x.txt',
    'absolute path': 'attachment; filename=/etc/passwd',
    'NUL': 'attachment; filename=a%00b.png',
    'drive path': 'attachment; filename=C:\\Windows\\x.txt',
  }
  Object.keys(hdrNames).forEach((k) => {
    test(`header name with ${k} stays inside the asset folder`, async () => {
      await setup()
      undici.request.mockResolvedValue(okResp('x', { 'content-disposition': hdrNames[k] }))
      await settle(assetStore.download(asset({ download_id: 'dl1' })))
      const list = files(baseAbs)
      expect(list).toHaveLength(1)
      expect(path.dirname(list[0])).toBe(path.join(baseAbs, 'en-us', 'assets', 'blt1'))
    })
  })

  test('S2: a symlink inside the base that points outside is refused (strict mode)', async () => {
    await setup({ backwardCompatibility: false })
    const outside = path.resolve('audit-symlink-target')
    fs.mkdirSync(outside, { recursive: true })
    try {
      fs.mkdirSync(path.join(baseAbs, 'en-us', 'assets'), { recursive: true })
      fs.symlinkSync(outside, path.join(baseAbs, 'en-us', 'assets', 'blt1'))
      undici.request.mockResolvedValue(okResp('x'))
      expect(await settle(assetStore.download(asset()))).toBe('rejected')
      expect(fs.readdirSync(outside)).toEqual([])
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })
})

describe('Round 3: N1, N4, N5', () => {
  test('N1: a 255 character file name downloads (temp name does not contain the file name)', async () => {
    await setup()
    const name = 'a'.repeat(251) + '.png'
    undici.request.mockResolvedValue(okResp('long'))
    await assetStore.download(asset({ filename: name }))
    const list = files(baseAbs)
    expect(list).toHaveLength(1)
    expect(path.basename(list[0])).toBe(name)
  })

  const outsideDir = path.resolve('audit-link-outside')
  const mkLink = (linkPath) => {
    fs.mkdirSync(path.join(outsideDir, 'assets', 'blt1'), { recursive: true })
    fs.writeFileSync(path.join(outsideDir, 'assets', 'blt1', 'a.png'), 'outside')
    fs.mkdirSync(path.dirname(linkPath), { recursive: true })
    fs.symlinkSync(outsideDir, linkPath)
  }
  afterEach(() => fs.rmSync(outsideDir, { recursive: true, force: true }))

  test('N4: unpublish and delete through a symlinked locale folder are refused and remove nothing (strict mode)', async () => {
    await setup({ backwardCompatibility: false })
    mkLink(path.join(baseAbs, 'en-us'))
    expect(await settle(assetStore.unpublish(asset()))).toBe('rejected')
    expect(await settle(assetStore.delete([asset()]))).toBe('rejected')
    expect(fs.readFileSync(path.join(outsideDir, 'assets', 'blt1', 'a.png'), 'utf8')).toBe('outside')
  })

  test('N4: download through a symlink creates nothing outside, and makes no request (strict mode)', async () => {
    await setup({ backwardCompatibility: false })
    mkLink(path.join(baseAbs, 'en-us'))
    undici.request.mockResolvedValue(okResp('new'))
    expect(await settle(assetStore.download(asset({ uid: 'blt-new' })))).toBe('rejected')
    expect(undici.request).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(outsideDir, 'assets', 'blt-new'))).toBe(false)
  })

  test('N4: a deliberate link below the base works when its target is listed in allowedRealPaths', async () => {
    await setup({ backwardCompatibility: false, allowedRealPaths: [outsideDir] })
    mkLink(path.join(baseAbs, 'en-us'))
    undici.request.mockResolvedValue(okResp('via link'))
    await assetStore.download(asset({ uid: 'blt-new' }))
    expect(fs.readFileSync(path.join(outsideDir, 'assets', 'blt-new', 'a.png'), 'utf8')).toBe('via link')
    await assetStore.unpublish(asset({ uid: 'blt-new' }))
    expect(fs.existsSync(path.join(outsideDir, 'assets', 'blt-new', 'a.png'))).toBe(false)
  })

  test('strict mode: the error names allowedRealPaths', async () => {
    await setup({ backwardCompatibility: false })
    mkLink(path.join(baseAbs, 'en-us'))
    const err = await assetStore.unpublish(asset()).then(() => null, (e) => e)
    expect(String(err.message)).toMatch(/allowedRealPaths/)
  })

  test('compatibility mode (default): a symlinked locale folder works as on master for download, unpublish and delete', async () => {
    await setup()
    mkLink(path.join(baseAbs, 'en-us'))
    undici.request.mockResolvedValue(okResp('via link'))
    await assetStore.download(asset({ uid: 'blt-new' }))
    expect(fs.readFileSync(path.join(outsideDir, 'assets', 'blt-new', 'a.png'), 'utf8')).toBe('via link')
    await assetStore.unpublish(asset({ uid: 'blt-new' }))
    expect(fs.existsSync(path.join(outsideDir, 'assets', 'blt-new', 'a.png'))).toBe(false)
    await assetStore.delete([asset({ uid: 'blt1' })])
    expect(fs.existsSync(path.join(outsideDir, 'assets', 'blt1'))).toBe(false)
  })

  test('compatibility mode keeps the path part refusal', async () => {
    await setup()
    undici.request.mockResolvedValue(okResp('x'))
    expect(await settle(assetStore.download(asset({ uid: '../data' })))).toBe('rejected')
    expect(await settle(assetStore.delete([asset({ uid: '..' })]))).toBe('rejected')
  })

  test('backwardCompatibility defaults to true and an explicit false survives the config merge', async () => {
    await setup()
    expect(store.getConfig().assetStore.backwardCompatibility).toBe(true)
    await setup({ backwardCompatibility: false })
    expect(store.getConfig().assetStore.backwardCompatibility).toBe(false)
  })

  test('strict mode: unpublish of a file that is itself a link removes only the link', async () => {
    await setup({ backwardCompatibility: false })
    const target = path.resolve('audit-link-file-target.png')
    fs.writeFileSync(target, 'keep')
    try {
      fs.mkdirSync(path.join(baseAbs, 'en-us', 'assets', 'blt1'), { recursive: true })
      fs.symlinkSync(target, path.join(baseAbs, 'en-us', 'assets', 'blt1', 'a.png'))
      await assetStore.unpublish(asset())
      expect(fs.existsSync(path.join(baseAbs, 'en-us', 'assets', 'blt1', 'a.png'))).toBe(false)
      expect(fs.readFileSync(target, 'utf8')).toBe('keep')
    } finally {
      fs.rmSync(target, { force: true })
    }
  })

  test('N4: a symlinked base directory still works', async () => {
    jest.resetModules()
    fs.mkdirSync(outsideDir, { recursive: true })
    fs.symlinkSync(outsideDir, baseAbs)
    undici = require('undici')
    store = require('../dist')
    assetStore = await store.start({ contentstack: {}, assetStore: { baseDir: BASE, downloadRetryDelay: 1 } })
    undici.request.mockResolvedValue(okResp('x'))
    await assetStore.download(asset())
    expect(fs.existsSync(path.join(outsideDir, 'en-us', 'assets', 'blt1', 'a.png'))).toBe(true)
    fs.unlinkSync(baseAbs)
  })

  test('N5: download_id without filename takes the name from the header', async () => {
    await setup()
    const a = asset({ download_id: 'dl1' })
    delete a.filename
    undici.request.mockResolvedValue(okResp('x', { 'content-disposition': 'attachment; filename=../../hdr.png' }))
    await assetStore.download(a)
    const list = files(baseAbs)
    expect(list).toHaveLength(1)
    expect(path.basename(list[0])).toBe('hdr.png')
  })

  test('N5: download_id without filename still checks the other parts before the request', async () => {
    await setup()
    const a = asset({ download_id: 'dl1', uid: '..' })
    delete a.filename
    expect(await settle(assetStore.download(a))).toBe('rejected')
    expect(undici.request).not.toHaveBeenCalled()
  })

  test('N5: a header name that is unusable and no filename rejects before any write', async () => {
    await setup()
    const a = asset({ download_id: 'dl1' })
    delete a.filename
    undici.request.mockResolvedValue(okResp('x', { 'content-disposition': 'attachment; filename=..' }))
    expect(await settle(assetStore.download(a))).toBe('rejected')
    expect(files(baseAbs)).toEqual([])
  })
})

describe('A3 host allowlist and https', () => {
  test('default: any host is downloaded', async () => {
    await setup()
    undici.request.mockResolvedValue(okResp('x'))
    await assetStore.download(asset({ url: 'https://example.invalid/v3/assets/k/d/a.png' }))
    expect(undici.request).toHaveBeenCalledTimes(1)
  })

  test('allowlist rejects another host without calling the client', async () => {
    await setup({ allowedHosts: ['assets.contentstack.io'] })
    undici.request.mockResolvedValue(okResp('x'))
    const r = await settle(assetStore.download(asset({ url: 'https://evil.example.invalid/a.png' })))
    expect(r).toBe('rejected')
    expect(undici.request).not.toHaveBeenCalled()
  })

  test('allowlist accepts a listed host', async () => {
    await setup({ allowedHosts: ['assets.contentstack.io'] })
    undici.request.mockResolvedValue(okResp('x'))
    await assetStore.download(asset())
    expect(undici.request).toHaveBeenCalledTimes(1)
  })

  test('requireHttps rejects http', async () => {
    await setup({ requireHttps: true })
    undici.request.mockResolvedValue(okResp('x'))
    const r = await settle(assetStore.download(asset({ url: 'http://assets.contentstack.io/a.png' })))
    expect(r).toBe('rejected')
    expect(undici.request).not.toHaveBeenCalled()
  })

  test('default: http still works (compatibility)', async () => {
    await setup()
    undici.request.mockResolvedValue(okResp('x'))
    await assetStore.download(asset({ url: 'http://assets.contentstack.io/a.png' }))
    expect(undici.request).toHaveBeenCalledTimes(1)
  })
})
