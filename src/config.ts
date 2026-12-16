
/*!
* contentstack-sync-asset-store-filesystem
* copyright (c) Contentstack LLC
* MIT Licensed
*/

export const defaultConfig = {
  assetStore: {
    // optional prefixing of asset in internal urls
    // assetFolderPrefixKey: 'dev-assets',
    // true: a symbolic link below the base directory is followed, as before.
    // false: the strict link rule applies (see the README, allowedRealPaths).
    // The path part checks (no .., no separators) are on in both modes.
    backwardCompatibility: true,
    baseDir: './_contents',
    pattern:  '/:locale/assets/:uid/:filename',
    patternWithBranch:  ':branch/:locale/assets/:uid/:filename',
    // optional seperator
    // seperator: '\/\/'
  },
}
