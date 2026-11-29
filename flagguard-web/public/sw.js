// No-op Service Worker to satisfy background browser checks and eliminate 404 log noise
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', () => self.clients.claim());
