/*
 * jsdom 31 depends on undici 8, which calls zlib.createZstdDecompress at load
 * time. That API only exists from Node 22.15. On older Node 22 versions the
 * test worker crashes before any test runs. This shim lets undici load; zstd
 * is never used by the tests. Remove once everyone runs Node >= 22.22.
 */
const zlib = require('node:zlib');

if (typeof zlib.createZstdDecompress !== 'function') {
  zlib.createZstdDecompress = function createZstdDecompress() {
    throw new Error('zstd decompression needs Node 22.15 or newer');
  };
}
if (typeof zlib.createZstdCompress !== 'function') {
  zlib.createZstdCompress = function createZstdCompress() {
    throw new Error('zstd compression needs Node 22.15 or newer');
  };
}
