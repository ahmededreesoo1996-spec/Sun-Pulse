// SUN Pulse: makes the page installable so the phone uses our icon instead of a letter.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function () { /* network only, nothing cached */ });
