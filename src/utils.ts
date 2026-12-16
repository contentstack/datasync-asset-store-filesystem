import { isAbsolute, relative, resolve as resolvePath, sep } from 'path'

const requiredKeysForPublish = ['url', 'locale', 'uid']
const requiredKeysForUnpublish = ['url', 'locale', 'filename', 'uid']

export const validatePublishAsset = (asset) => {
    requiredKeysForPublish.forEach((key) => {
      if (!(key in asset)) {
        throw new Error(`${key} is missing in asset publish!\n${JSON.stringify(asset)}`)
      }
    })
}

export const validateUnPublishAsset = (asset) => {
    requiredKeysForUnpublish.forEach((key) => {
      if (!(key in asset)) {
        throw new Error(`${key} is missing in asset unpublish!\n${JSON.stringify(asset)}`)
      }
    })
}

export const sanitizePath = (str) => str?.replace(/^(\.\.(\/|\\|$))+/, '');
/**
 * Reduces a file name that came from outside (for example a content-disposition
 * header) to a safe base name. Returns undefined when nothing usable is left.
 */
export const sanitizeFileName = (name) => {
  if (typeof name !== 'string') {
    return undefined
  }
  // NUL and control characters out, both separators treated as separators
  const cleaned = name.replace(/[\u0000-\u001f]/g, '')
  const parts = cleaned.split(/[\\/]/)
  const base = parts[parts.length - 1].trim()
  if (!base || base === '.' || base === '..') {
    return undefined
  }
  return base
}

/**
 * Requires one value that becomes a single path part (uid, locale, file name, ...)
 * to be a plain name: a string or number, not empty, not "." or "..", no "/" or "\\",
 * no NUL. A name with two dots inside, like "a..b.png", is a plain name and is allowed.
 */
export const assertSafeSegment = (name: string, value: any) => {
  const text = typeof value === 'number' ? String(value) : value
  if (
    typeof text !== 'string' ||
    text.length === 0 ||
    text === '.' ||
    text === '..' ||
    text.indexOf('/') !== -1 ||
    text.indexOf('\\') !== -1 ||
    text.indexOf('\u0000') !== -1
  ) {
    throw new TypeError(`Invalid ${name} for an asset path: ${JSON.stringify(value)}`)
  }
  return text
}

/**
 * Resolves a target path and requires it to stay strictly inside the parent folder
 * (or equal to it when allowEqual is set). Throws when it does not.
 */
export const assertInside = (parentDir: string, target: string, allowEqual = false) => {
  const base = resolvePath(parentDir)
  const resolved = resolvePath(target)
  const rel = relative(base, resolved)
  if (!rel) {
    if (allowEqual) {
      return resolved
    }
    throw new Error(`Path is not inside its folder: ${resolved}`)
  }
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error(`Path is outside its folder: ${resolved}`)
  }
  return resolved
}
