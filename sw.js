importScripts("/baremux/index.js");
importScripts("/uv/uv.bundle.js");
importScripts("/uv/uv.config.js");
importScripts("/uv/uv.sw.js");

const uv = new UVServiceWorker();
self.addEventListener("fetch", e => e.respondWith(uv.fetch(e)));
