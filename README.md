# MobileGems Outreach

Chrome extension for reviewing personalized B2B email from a Google Sheet and sending the approved messages through the user's own Gmail account.

The marketing site in the parent folder is a separate package. This directory has its own dependencies, tests, and build.

## Develop

```bash
cd outreach-extension
npm install
npm test
npm run dev
```

`npm run dev` opens the full workflow with sample prospects. Sample mode never calls Gmail.

## Load the extension

1. `npm run build`
2. Open `chrome://extensions`, enable Developer mode, and choose `outreach-extension/dist`.
3. Pin the extension. The icon opens the side panel.

## Google OAuth

The extension uses `chrome.identity` and a Chrome extension OAuth client. There is no client secret. Do not paste a desktop-client secret into this project.

1. In Google Cloud, enable the Gmail API, Google Sheets API, and Google Drive API.
2. Create an OAuth client of type **Chrome extension**.
3. Set the application id to the id shown on `chrome://extensions`.
4. Copy `oauth.local.example.json` to `oauth.local.json` and paste the client id once. It already ends in `.apps.googleusercontent.com`. Do not add that ending again.
5. Run `npm run build` again and reload the extension.

`npm run build` deletes `dist` and copies `public/manifest.json`, which keeps the placeholder. Put the client id in `oauth.local.json`. The build writes it back into `dist/manifest.json`. Editing only the file inside `dist` gets wiped.

Scopes:

- `spreadsheets` reads the tab you choose. A sent email sets Status to Sent and stores a date serial in First contacted, shown as yyyy-mm-dd. Last contacted is not written.
- `drive.metadata.readonly` lists spreadsheet names, not file contents.
- `gmail.send` sends as the signed-in user.
- `gmail.metadata` checks Sent for a message id. It does not read the inbox.
- `gmail.settings.basic` reads the Gmail signature and the send-as name. It does not read the inbox.

Adding these scopes means reloading the extension and connecting again. Stay on the Testing consent screen. Do not publish the OAuth client.

Access tokens stay in Chrome's identity store. They are not written to `chrome.storage` or `localStorage`.

## What the queue does

Sends are sequential. The default gap is 45 seconds plus up to 15 seconds of jitter, with a daily cap of 20. Chrome may not wake a service worker faster than its alarm limit, so the gap cannot be set below 30 seconds.

The gap is there to avoid accidental bursts and to leave room for Gmail quotas. It does not affect inbox placement. A successful API response does not mean the message reached the inbox.

Invalid addresses are never queued. Unverified addresses wait for an explicit setting and a manual approval. Permanent failures are not retried. If a send ends without a message id, the queue pauses and checks Sent before it will try again.

## Templates

Gmail's saved Templates feature has no API. Gmail stores them as drafts. The template step can copy a draft into the one Outreach template. The original draft stays in Gmail. The same subject and message are used for every row. The greeting fills in from the contact: a first name, a last name, a company, or a plain "Hi,". A single word in a full-name column is treated as a first name. A surname-only column has to be mapped to Contact last name. No model rewrites a message while sending.

Only rows whose status is "to contact" or "to discuss" can be approved or sent. When Gmail accepts a message, that status becomes "Sent". First contacted receives a date serial formatted yyyy-mm-dd. A `=DATE(year,month,day)` formula is not used, because this sheet’s locale rejects the commas and shows `#ERROR!`. Approving a row does not change the sheet. The review card shows an App Store Tracker link for each Apple listing. `https://apps.apple.com/us/app/sylvi-language-penpals/id6478706305` becomes `https://www.appstoretracker.com/app/sylvi-language-penpals-6478706305`. The email body leaves that link out.

The default copy follows the maintained MobileGems templates. The archive of previously sent mail is not stored in this repo and is not used as training data.

## Tests

```bash
npm test
```

The suite covers column mapping, greeting rules, validation states, duplicate prevention, and Gmail error classes.
