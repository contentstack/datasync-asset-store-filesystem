/*!
 * contentstack-sync-asset-store-filesystem
 * copyright (c) Contentstack LLC
 * MIT Licensed
 */

import {
  debug as Debug,
} from 'debug'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
} from 'fs'
import { randomBytes } from 'crypto'
import { pipeline } from 'stream'
import { URL } from 'url'
import {
  cloneDeep,
} from 'lodash'
import {
  dirname,
  join,
  resolve as resolvePath,
} from 'path'
import { request } from 'undici'
import { rimraf } from 'rimraf'
import {
  getAssetLocation,
  getFileLocation,
} from './index'
import {
  validatePublishAsset,
  validateUnPublishAsset,
  sanitizeFileName,
  assertInside,
} from './utils'
import { messages } from './messages'

const debug = Debug('asset-store-filesystem')

// same as the undici default, so the behaviour is unchanged unless the option is set
const DEFAULT_TIMEOUT = 300000
const DEFAULT_RETRIES = 2
const DEFAULT_RETRY_DELAY = 500
const LOCAL_ERRORS = ['ENOSPC', 'EACCES', 'EPERM', 'EISDIR', 'EROFS', 'ENOTDIR', 'ENAMETOOLONG', 'EDQUOT', 'EEXIST']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

interface IAsset {
  locale: string,
    url: string,
    uid: string,
    // created/calculated from the pattern keys provided
    _internal_url ?: string,
    // apiVersion, apiKey and download_id are calculated from asset's url
    apiVersion ?: string,
    apiKey ?: string,
    download_id ?: string,
    // calculated from asset url when asset is of type RTE
    filename ?: string,
    // does not exist in RTE/Markdown assets
    title ?: string,
    [propName: string]: any,
}

/**
 * @class
 * @private
 * @summary Class that downloads and deletes assets from FS DB
 * @example
 * const assetStore = new FSAssetStore(config)
 * return assetStore.download(asset)
 *  .then()
 *  .catch()
 * @returns {FSAssetStore}
 */
export class FSAssetStore {
  private readonly config: any

  constructor(config) {
    this.config = config.assetStore
  }

  /**
   * @public
   * @method download
   * @description Downloads the asset object onto local fs. The file is written
   * to a temporary name and renamed on success. A failed or partial download is
   * removed. Network errors, timeouts, 429 and 5xx are retried a bounded number of times.
   * @param  {object} asset Asset object details
   * @returns {Promise} returns the asset object, if successful.
   */
  public download(asset) {
    debug(messages.info.assetDownloadInitiated(asset))

    return Promise.resolve().then(() => {
      validatePublishAsset(asset)
      this.checkUrl(asset.url)
      // Path errors can never succeed: find them before the request.
      // (an asset with download_id and no filename gets its name from the response header later)
      const early = this.locate(asset.hasOwnProperty('download_id') && !asset.filename ? { ...asset, filename: 'name' } : asset)
      this.checkRealPath(early.folderPath)
      const retries = this.num('downloadRetries', DEFAULT_RETRIES)
      const delay = this.num('downloadRetryDelay', DEFAULT_RETRY_DELAY)
      const attempt = (n: number): Promise<any> => {
        return this.downloadOnce(asset).catch((error) => {
          if (n < retries && !(error && error.noRetry)) {
            debug(`Download attempt ${n + 1} failed, retrying: ${error && error.message}`)
            return sleep(delay * Math.pow(2, n)).then(() => attempt(n + 1))
          }
          debug(messages.info.assetDownloadFailed(asset.uid))
          throw error && error.original !== undefined ? error.original : error
        })
      }
      return attempt(0)
    })
  }

  private num(key: string, fallback: number): number {
    const v = this.config && this.config[key]
    return typeof v === 'number' && v >= 0 ? v : fallback
  }

  /**
   * Optional host allowlist (assetStore.allowedHosts) and https requirement
   * (assetStore.requireHttps). Both are off by default.
   */
  private checkUrl(url: string) {
    let parsed
    try {
      parsed = new URL(encodeURI(url))
    } catch (e) {
      throw new Error(messages.errors.invalidUrl(url))
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(messages.errors.invalidUrl(url))
    }
    if (this.config && this.config.requireHttps === true && parsed.protocol !== 'https:') {
      throw new Error(messages.errors.httpsRequired(url))
    }
    const allowed = this.config && this.config.allowedHosts
    if (Array.isArray(allowed) && allowed.length) {
      const host = parsed.hostname.toLowerCase()
      if (!allowed.some((h) => typeof h === 'string' && h.toLowerCase() === host)) {
        throw new Error(messages.errors.hostNotAllowed(host))
      }
    }
  }

  /** The base directory, as the location helpers build it. */
  private baseDirPath(): string {
    const parts: string[] = []
    if (this.config.assetFolderPrefixKey && typeof this.config.assetFolderPrefixKey === 'string') {
      parts.push(this.config.assetFolderPrefixKey)
    }
    String(this.config.baseDir || '').split('/').forEach((p) => { if (p) { parts.push(p) } })
    return resolvePath(join.apply(this, parts))
  }

  /**
   * Builds the file and folder path of an asset and checks them: every part is a plain
   * name (see getFileLocation), the folder is inside the base directory, and the file is
   * strictly inside its own folder.
   */
  private locate(asset): { filePath: string, folderPath: string } {
    const base = this.baseDirPath()
    const filePathArray = getFileLocation(asset, this.config)
    const folderPathArray = cloneDeep(filePathArray)
    folderPathArray.splice(folderPathArray.length - 1)
    const folderPath = resolvePath(join.apply(this, folderPathArray))
    const filePath = resolvePath(join.apply(this, filePathArray))
    assertInside(base, folderPath, true)
    assertInside(folderPath, filePath)
    return { filePath, folderPath }
  }

  /**
   * Symbolic link rule. The base directory is resolved once with realpath (the base itself may be a link).
   * The nearest existing folder at or above the target is resolved too. Its real path must be inside the real
   * base, or inside a real path the operator listed in assetStore.allowedRealPaths. Nothing is created or
   * removed before this check.
   */
  private checkRealPath(target: string) {
    // compatibility mode (default): links are followed, as before
    if (!this.config || this.config.backwardCompatibility !== false) {
      return
    }
    const base = this.baseDirPath()
    let existing = resolvePath(target)
    while (!existsSync(existing)) {
      const up = dirname(existing)
      if (up === existing) { return }
      existing = up
    }
    // nothing exists inside the base yet: there is no link to follow
    try { assertInside(base, existing, true) } catch (e) { return }
    const realExisting = realpathSync(existing)
    const roots = [realpathSync(existsSync(base) ? base : existing)]
    const allowed = this.config && this.config.allowedRealPaths
    if (Array.isArray(allowed)) {
      allowed.forEach((p) => { try { roots.push(realpathSync(p)) } catch (e) { /* not there */ } })
    }
    const ok = roots.some((root) => {
      try { assertInside(root, realExisting, true); return true } catch (e) { return false }
    })
    if (!ok) {
      throw new Error(`A symbolic link leads out of the asset base directory: ${realExisting}. If this is on purpose, list its real path in assetStore.allowedRealPaths, or set assetStore.backwardCompatibility to true.`)
    }
  }

  /** The asset folder, strictly inside the folder above it, which is inside the base. */
  private locateFolder(asset): string {
    const base = this.baseDirPath()
    const filePathArray = getFileLocation(asset, this.config)
    const folderPath = resolvePath(join.apply(this, filePathArray.slice(0, -1)))
    const parentPath = resolvePath(join.apply(this, filePathArray.slice(0, -2)))
    assertInside(base, parentPath, true)
    assertInside(parentPath, folderPath)
    // the folder itself may be a link: removing it removes the link only, so its parent is checked
    this.checkRealPath(dirname(folderPath))
    return folderPath
  }

  private downloadOnce(asset): Promise<any> {
    const timeout = this.num('downloadTimeout', DEFAULT_TIMEOUT)
    let tmpPath: string | undefined
    return Promise.resolve(request(encodeURI(asset.url), { headersTimeout: timeout, bodyTimeout: timeout } as any))
      .then((resp: any) => {
        const status = resp.statusCode
        if (status !== 200) {
          // drain the body so the socket is freed
          try { if (resp.body && typeof resp.body.resume === 'function') { resp.body.resume() } } catch (e) { /* ignore */ }
          const err: any = new Error(messages.errors.assetDownloadFailed(asset))
          // the caller gets the message text, as before
          err.original = messages.errors.assetDownloadFailed(asset)
          // redirects are not followed, and client errors other than 408 and 429 are final
          if (status >= 300 && status < 500 && status !== 408 && status !== 429) {
            err.noRetry = true
          }
          throw err
        }
        let filePath: string
        let folderPath: string
        try {
          if (asset.hasOwnProperty('download_id')) {
            const attachment = resp.headers['content-disposition']
            let raw
            if (typeof attachment === 'string') {
              raw = attachment.split('=')[1]
            } else if (Array.isArray(attachment) && attachment.length > 0) {
              raw = attachment[0].split('=')[1]
            }
            if (raw !== undefined) {
              let decoded = raw
              try { decoded = decodeURIComponent(raw) } catch (e) { /* keep raw */ }
              const safe = sanitizeFileName(decoded)
              if (safe) {
                asset.filename = safe
              }
            }
          }
          asset._internal_url = getAssetLocation(asset, this.config)
          const located = this.locate(asset)
          filePath = located.filePath
          folderPath = located.folderPath
          // a symbolic link below the base must not lead out of it, checked before anything is created
          this.checkRealPath(folderPath)
          if (!existsSync(folderPath)) {
            mkdirSync(folderPath, { recursive: true, mode: 0o755 })
          }
          // short random name in the same folder: it never contains the file name, so a long file name still fits
          tmpPath = join(folderPath, `.${randomBytes(6).toString('hex')}.part`)
        } catch (error) {
          // the body was not read: free the connection, and do not retry a local error
          try { if (resp.body && typeof resp.body.destroy === 'function') { resp.body.destroy() } } catch (e) { /* ignore */ }
          if (error && typeof error === 'object') {
            error.noRetry = true
          }
          throw error
        }
        const target = tmpPath
        return new Promise((resolve, reject) => {
          pipeline(resp.body, createWriteStream(target), (err) => {
            if (err) {
              // errors on the local disk can not succeed on a retry
              if (err.code && LOCAL_ERRORS.indexOf(err.code) !== -1) {
                (err as any).noRetry = true
              }
              return reject(err)
            }
            try {
              renameSync(target, filePath)
            } catch (e) {
              (e as any).noRetry = true
              return reject(e)
            }
            tmpPath = undefined
            return resolve(asset)
          })
        })
      })
      .catch((error) => {
        if (tmpPath) {
          try { unlinkSync(tmpPath) } catch (e) { /* already gone */ }
        }
        throw error
      })
  }

  /**
   * @private
   * @method delete
   * @description Delete the asset from fs db
   * @param {array} assets Assets to be deleted
   * @returns {Promise} returns the asset object, if successful.
   */
  public delete(assets: IAsset[]) {
    debug(messages.info.assetDeletionInitiated(), JSON.stringify(assets))
    const asset = assets[0]

    return new Promise((resolve, reject) => {
      try {
        validateUnPublishAsset(asset)
        const folderPath = this.locateFolder(asset)
        if (existsSync(folderPath)) {
          return Promise.resolve()
            .then(() => rimraf(folderPath))
            .then(() => resolve(asset))
            .catch((error) => {
              debug(messages.info.assetFileRemovalError(folderPath));
              return reject(error);
            });
        } else {
          debug(messages.info.folderPathNotExist(folderPath))

          return resolve(asset)
        }
      } catch (error) {
        return reject(error)
      }
    })
  }

  /**
   * @private
   * @method unpublish
   * @description Unpublish the asset from filesystem
   * @param  {object} asset Asset to be unpublished
   * @returns {Promise} returns the asset object, if successful.
   */
  public unpublish(asset: IAsset) {
    debug(messages.info.assetUnpublishInitiated(asset))

    return new Promise((resolve, reject) => {
      try {
        validateUnPublishAsset(asset)
        const filePath = this.locate(asset).filePath
        // the file may be a link: removing it removes the link only, so its folder is checked
        this.checkRealPath(dirname(filePath))
        if (existsSync(filePath)) {
          return Promise.resolve()
            .then(() => rimraf(filePath))
            .then(() => resolve(asset))
            .catch((error) => {
              debug(messages.info.assetFileRemovalError(filePath));
              return reject(error);
            });
        }
        debug(messages.info.filePathNotExist(filePath))

        return resolve(asset)
      } catch (error) {
        return reject(error)
      }
    })
  }
}
