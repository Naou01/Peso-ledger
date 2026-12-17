# Peso ledger

Personal finance app (PWA). Hosted on GitHub Pages; sign-in and data in your own Firebase project.
Your financial records are stored in Firebase, never in this repository.

## Setup (once, easiest on a computer)

### 1. Put the files on GitHub
1. On github.com create a new repository, for example `peso-ledger`. On a free GitHub plan it must be **Public** for Pages to work.
2. **Add file > Upload files**, drag in all the files from this folder, then **Commit changes**.
3. **Settings > Pages**: Source = *Deploy from a branch*, Branch = `main`, folder `/ (root)`, **Save**.
4. After a minute or two the address appears there: `https://YOUR-USERNAME.github.io/peso-ledger/`

### 2. Create the Firebase project (free Spark plan)
1. Go to https://console.firebase.google.com and **Create a project**. Analytics is not needed.
2. **Authentication > Get started > Sign-in method > Google > Enable**.
3. **Authentication > Settings > Authorized domains > Add domain**: `YOUR-USERNAME.github.io`
4. **Firestore Database > Create database**. Choose **production mode** and a location near you (for example `asia-southeast1`, Singapore).
5. **Firestore Database > Rules**: paste `firestore.rules`, change `YOUR_GMAIL@gmail.com` to your address (lowercase), **Publish**.

### 3. Connect the two
1. Firebase **Project settings > General > Your apps > Web (`</>`)**. Register the app (no Firebase Hosting).
2. Copy `apiKey`, `authDomain`, `projectId` and `appId`.
3. On GitHub open `firebase-config.js`, click the pencil, replace the four PASTE values, **Commit**.

### 4. Install on Android
Open your github.io address in Chrome, sign in with Google, then **⋮ > Add to Home screen > Install**.
Sign in and let it load once while online before relying on it offline.

## Your data
- **Back up:** Backup and settings > Download backup. Do this monthly. Never upload a backup file to this public repository.
- **Restore / move from the claude.ai version:** Backup and settings > Restore from backup.
- **Reports:** Reports > Excel, PDF or CSV.
- **Reminders:** Bills > Add reminders to phone calendar (creates an .ics file for Google Calendar).

## Updating
Upload the changed files over the old ones. Keep your own `firebase-config.js`. Reopen the app twice to pick up the change.

## Limitations
- No automatic push notifications.
- Signing in the first time, and syncing between devices, need internet.
- Receipts are images only.
- If GitHub emails you about an exposed Google API key: the Firebase web key is meant to be public; your rules protect the data.
