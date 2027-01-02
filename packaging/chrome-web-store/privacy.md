# Privacy practices: dashboard answers

## Single purpose

Connect the Infinitary desktop app to the person's opted-in Google Chrome profile so it can open and operate Chrome tabs for Infinitary tasks.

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

Do not treat signing in with Chrome as a request to collect **Authentication information**. The extension does not request passwords or read Chrome's credential store, site cookie storage, or sign-in headers. It does store local connection identity and trust material to authenticate the desktop app; disclose this in the privacy policy. Do not remove a checked category based solely on the local relay; review the dashboard's labels against the submitted build and these disclosures before certifying.

Transfer: the extension passes task-page information to the local desktop app. The app can send material needed for the task to the AI provider the person chose, and the browser sends normal requests and user-directed input to the relevant websites. No sale, advertising, profiling or credit decisions. The publisher confirms the dashboard's Limited Use certifications for the submitted build. The extension does not send this data to Infinitary Labs.

Privacy policy URL: <https://docs.getinfinitary.com/own-chrome-privacy.txt>.

## Reviewer notes

Install the provided Infinitary desktop reviewer build on the same computer and connect an AI provider in the app. The public download cannot use the draft item yet. Add the extension in Chrome, then in the app open Settings → Integrations → Your own Chrome and turn on “Use my own Chrome for tasks.” Once it says Chrome is connected, ask a task to open `https://example.com/` and read its heading. It opens a task tab in Chrome and Chrome shows its debugging notice. Press Cancel on the notice or Stop browser in the task; a later page can open in the app's separate browser. No site credentials are needed for this example. Supply Google with the matching reviewer build and any required test access when submitting. Do not send credentials in the listing or commit them here.
