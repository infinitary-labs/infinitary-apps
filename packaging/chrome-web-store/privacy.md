# Privacy practices: dashboard answers

## Single purpose

Connect the Infinitary desktop app to the person's opted-in Google Chrome or Microsoft Edge profile so it can open and operate that browser's tabs for Infinitary tasks.

## Permission justifications

| Permission | Answer |
| --- | --- |
| `alarms` | Retry the local app connection when the desktop app was closed or the connection ended. The alarm retries a disconnected native port; it does not read pages. |
| `debugger` | Read and operate task pages (including frames), take screenshots, and check navigations before requests reach sites that ask first. The extension attaches only to tabs it opened for Infinitary; it accepts a fixed set of page commands and bundled scripts. No arbitrary script text or cookie read is exposed. |
| `nativeMessaging` | Exchange task commands and page results with the Infinitary desktop app on the same computer through its registered native messaging relay. This is not an Internet connection. |
| `tabGroups` | Give each task's tabs a named group so the person can see and close them together. |
| Host permissions | None. No content scripts are registered through the manifest. |

## Remote code

**No.** The extension's service worker and named page scripts are bundled in the ZIP. The native app sends named commands and data, not executable code for the extension. Websites run their own code in their ordinary Chrome page context.

## Data usage

Disclose **Website content**, **Web history** (addresses of task pages, not a read of the Chrome history database), and **User activity** (task-page interactions and the person's take/return-control action). The extension works only with task tabs. It may handle page text, images, screenshots, downloads, uploads and form content as needed for a task. It may encounter **Personally identifiable information**, **Health information**, **Financial and payment information**, **Personal communications**, or **Location** if those are present in task-page content; include these categories rather than claiming they cannot be handled. It does not independently collect identity, payment, health, communications or location data in the background.

Tick **Authentication information**. A task page can display a recovery code or key, and the extension handles sign-in headers within Chrome. The extension does not ask for passwords or read Chrome's saved passwords or cookie store. It preserves a site's existing session but strips sign-in headers before passing network events to the app. It stores local connection identity and trust material to authenticate the desktop app.

Transfer: the extension passes task-page information to the local desktop app. The app can send material needed for the task to the AI provider the person chose, and the browser sends normal requests and user-directed input to the relevant websites. No sale, advertising, profiling or credit decisions. The publisher confirms the dashboard's Limited Use certifications for the submitted build. The extension does not send this data to Infinitary Labs.

Privacy policy URL: <https://docs.getinfinitary.com/own-chrome-privacy.txt>.

## Reviewer notes

Install Infinitary desktop alpha [ALPHA VERSION] from [ALPHA DOWNLOAD URL] and connect an AI provider in the app. Stable builds cannot use the draft item. Extract the matching unpacked extension from [UNPACKED EXTENSION DOWNLOAD URL]. In Chrome, open `chrome://extensions`, turn on Developer mode, and choose Load unpacked. Select the extracted folder that contains `manifest.json`. The file includes the draft’s public key so Chrome uses the draft’s ID; the Store upload ZIP is not a substitute. In the app, open Settings → Integrations → Your own Chrome or Edge and turn on “Use my own Chrome for tasks.” Once it says Chrome is connected, ask a task to open `https://example.com/` and read its heading. It opens a task tab in Chrome and Chrome shows its debugging notice. Press Cancel on the notice or Stop browser in the task; a later page can open in the app's separate browser. No site credentials are needed for this example.
