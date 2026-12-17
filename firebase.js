// Sign-in and storage for the self-hosted app: Firebase Auth + Cloud Firestore.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, collection, getDoc, setDoc, deleteDoc, onSnapshot, waitForPendingWrites, terminate, clearIndexedDbPersistence } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import config from './firebase-config.js';

const gate = document.getElementById('gate');
const say = (text, button) => {
  gate.hidden = false;
  gate.querySelector('p').textContent = text;
  gate.querySelector('button').hidden = !button;
};
const flag = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: k => { try { localStorage.setItem(k, '1'); } catch (e) {} } };

if (String(config.apiKey).startsWith('PASTE')) {
  say('Setup is not finished. Put your Firebase settings in firebase-config.js (step 3 of the README).');
} else {
  const app = initializeApp(config), auth = getAuth(app);
  const fs = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  // A write shows up immediately from the local copy; do not wait for the server, so saving works offline.
  const send = p => { p.catch(e => window.toast('The cloud rejected a change (' + e.code + '). It was not saved.')); return Promise.resolve(); };
  const ref = path => {
    const r = doc(fs, path);
    return {
      get: async () => { const s = await getDoc(r); return { exists: s.exists(), data: () => s.data() }; },
      set: d => send(setDoc(r, d)),
      update: d => send(setDoc(r, d, { merge: true })),
      delete: () => send(deleteDoc(r)),
    };
  };
  const db = {
    doc: ref,
    collection: path => ({
      doc: id => ref(path + '/' + id),
      onSnapshot: (next, error) => onSnapshot(collection(fs, path), { includeMetadataChanges: true }, snap => {
        if (!snap.metadata.fromCache) flag.set('synced:' + path);
        // An offline copy is only trusted once this device has synced fully at least once.
        const fromCache = snap.metadata.fromCache && !flag.get('synced:' + path);
        next({ docs: snap.docs.map(d => ({ id: d.id, data: () => d.data() })), metadata: { fromCache } });
      }, error),
    }),
  };
  const downloads = {
    save: async ({ filename, data }) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
      a.download = filename; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      return { status: 'saved' };
    },
  };
  window.hostReady({ downloads });

  gate.querySelector('button').onclick = () => signInWithPopup(auth, new GoogleAuthProvider())
    .catch(e => say('Sign-in did not finish (' + e.code + ').', true));
  let signedIn = false;
  onAuthStateChanged(auth, user => {
    if (user) {
      signedIn = true; gate.hidden = true;
      window.hostReady({ db, user: { id: async () => user.uid } });
      window.signOutApp = async () => {
        if (!navigator.onLine) return window.toast('Connect to the internet before signing out, so nothing is lost.');
        await waitForPendingWrites(fs);
        await signOut(auth);
        await terminate(fs); await clearIndexedDbPersistence(fs).catch(() => {});
        try { localStorage.clear(); } catch (e) {}
        location.reload();
      };
      window.signedInAs = user.email; window.render();
    } else if (!signedIn) say('Sign in to see your records.', true);
  });
}
