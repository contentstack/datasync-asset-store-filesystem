[![Contentstack](https://www.contentstack.com/docs/static/images/contentstack.png)](https://www.contentstack.com/)

Contentstack is a headless CMS with an API-first approach. It is a CMS that developers can use to build powerful cross-platform applications in their favorite languages. Build your application frontend, and Contentstack will take care of the rest. [Read More](https://www.contentstack.com/).


## Contentstack DataSync Asset Store Filesystem

Contentstack DataSync lets you sync your Contentstack data with your database, enabling you to save data locally and serve content directly from your database. It is a combination of four powerful modules that is [DataSync Webhook Listener](https://github.com/contentstack/webhook-listener), [DataSync Manager](https://github.com/contentstack/datasync-manager), [DataSync Asset Store Filesystem](https://github.com/contentstack/datasync-asset-store-filesystem), DataSync Content Store — [Filesystem](https://github.com/contentstack/datasync-content-store-filesystem) and [MongoDB](https://github.com/contentstack/datasync-content-store-mongodb).

The Asset Store Filesystem is one of the modules on Contentstack DataSync. The Sync Manager fetches the data from the server and passes it to the Content Store. The Content Store then classifies the data and sends a request to the Asset Store to download and store the assets in the Asset Store.


## Prerequisite

Node.js 20+


## Usage

This is how the datasync-asset-store-filesystem is defined in the boilerplate:
  
```js
const assetStore = require('@contentstack/datasync-asset-store-filesystem')// <<--
const contentStore = require('@contentstack/datasync-content-store-filesystem')
const listener = require('@contentstack/webhook-listener')
const syncManager = require('@contentstack/datasync-manager')
const config = require('./config')

syncManager.setAssetStore(assetStore) // Sets required asset store to sync manager.
syncManager.setContentStore(contentStore)
syncManager.setListener(listener)
syncManager.setConfig(config)

syncManager.start()
  .then(() => {
    console.log('Contentstack sync started successfully!')
  })
  .catch(console.error)
```


## Configuration

|Property | DataType|Default|Description
|--|--|--|--|
| content-store-filesystem.baseDir|string |./_contents |**Optional**. The location of the file for storing the contents|
| assetStore.downloadTimeout | number | 300000 | **Optional**. Milliseconds to wait for response headers and between body chunks (not a total time limit). The default is the undici default. `0` switches the timeouts off. |
| assetStore.downloadRetries | number | 2 | **Optional**. Retries after a network error, timeout, 408, 429 or 5xx. Other 4xx answers are not retried. |
| assetStore.downloadRetryDelay | number | 500 | **Optional**. First retry delay in milliseconds. It doubles on each retry. |
| assetStore.allowedHosts | string[] | none (off) | **Optional**. When set, only asset urls on these exact host names are downloaded. No wildcard, no port match. |
| assetStore.backwardCompatibility | boolean | true | **Optional**. `true` follows symbolic links below the base as before. `false` turns the strict link rule on. Recommended: `false`. |
| assetStore.allowedRealPaths | string[] | none | **Optional**. Only with `backwardCompatibility: false`. Real paths that a symbolic link below the base directory may lead to. |
| assetStore.requireHttps | boolean | false | **Optional**. When true, `http:` asset urls are rejected. |

A download is written to a short temporary file (`.<random>.part`) in the same folder and renamed when complete. A failed or partial download is
removed. Redirects are not followed. A failure that cannot succeed on a retry (a bad path, a disk error, a 3xx
or 4xx answer) is not retried. A final non 200 answer rejects with the message text, as before.

Path safety: every value that becomes a path part (`uid`, `locale`, `filename`, and any other pattern key)
must be a plain name: not empty, not `.` or `..`, with no `/`, `\` or NUL. The file name from a
`content-disposition` header is reduced to a base name. The file must stay inside its own asset folder, a
`delete` must stay inside the folder above it. Otherwise the call is rejected. A value with a slash is
refused even in a custom pattern (it used to make a nested folder).

Symbolic link rule, two modes, chosen by `assetStore.backwardCompatibility` (default `true`):

- `true` (default, as before): a symbolic link below the base directory is followed on `download`,
  `unpublish` and `delete`. **What this leaves open:** anyone who can already write inside the asset base
  directory can plant a link and redirect the sync process to write, or recursively delete, somewhere else.
  No code in this library creates a link, and a remote sender cannot plant one, so the risk is local. The
  path part checks above are on in both modes.
- `false` (recommended): the base directory is resolved once with `realpath` (the base itself may be a link).
  Before any folder is created or anything is removed, the nearest existing folder at or above the target is
  resolved too, and its real path must be inside the real base directory or inside a path listed in
  `assetStore.allowedRealPaths` (default: none). A link below the base that points outside, for example a
  locale folder on another volume, is refused unless the operator lists its real target. A file or folder
  that is itself a link is removed as a link, without following it. The error names `allowedRealPaths`.

Note: a failing download is now retried up to `downloadRetries` times (default 2), so it can take up to
three times as long to fail. Set `downloadRetries: 0` for the old single try.
 

## Further Reading

-   [Getting started with Contentstack DataSync](https://www.contentstack.com/docs/guide/synchronization/contentstack-datasync)
   
-   [Contentstack DataSync](https://www.contentstack.com/docs/guide/synchronization/contentstack-datasync/configuration-files-for-contentstack-datasync) doc lists the configuration for different modules

   
## Support and Feature requests

If you have any issues working with the library, please file an issue [here](https://github.com/contentstack/datasync-asset-store-filesystem/issues) at Github.

You can send us an e-mail at [support@contentstack.com](mailto:support@contentstack.com) if you have any support or feature requests. Our support team is available 24/7 on the intercom. You can always get in touch and give us an opportunity to serve you better!


## License

This repository is published under the [MIT license](LICENSE).