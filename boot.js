// Lets the app ask for storage before sign-in has finished.
(() => {
  const waiting = {}, slot = n => waiting[n] || (waiting[n] = (() => { let done; const p = new Promise(r => done = r); return { p, done }; })());
  window.host = { use: n => slot(n).p };
  window.hostReady = api => { for (const [n, v] of Object.entries(api)) slot(n).done(v); };
})();
