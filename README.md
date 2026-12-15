# Outreach

The Chrome extension and the web app share one workflow. Import a prospect sheet, map the columns, review each email, and send the approved notes through your own Gmail account.

## Extension

```bash
cd extension
npm install
npm test
npm run build
```

Load `extension/dist` at chrome://extensions, then reload. The extension keeps its own dark side panel.

## Web

```bash
cd web
npm install
npm run dev
```

Open http://localhost:5173. The send queue runs only while this tab stays open. Closing it pauses the wait until you open the app again.

Google sign-in needs an OAuth client of type Web application, with no client secret. Add the address in the browser bar, such as `http://localhost:5173`, under Authorized JavaScript origins. No path and no trailing slash. Enable the Gmail, Sheets, and Drive APIs, and paste the client id on the first screen. A Chrome extension client cannot be used here.

Sample prospects stay in the browser and are not sent.

GitHub still shows the previous single-package layout until these commits are pushed.
