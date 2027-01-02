# Infinitary on the Chrome Web Store

## Fill the item

| Dashboard field | Source |
| --- | --- |
| Languages | All 14 extension languages, using the package’s locale names |
| Category | Productivity → Workflow & Planning |
| Name and description | [Listing copy by language](listing/); the package supplies the name and the short summary from the catalog |
| Store icon | [`icon.png` at the root of the ZIP](../build/linux-icons/128x128.png), 128 × 128 |
| Screenshots, in order | [Settings](images/settings.png), then [consent](images/consent.png), both 1280 × 800 |
| Small promo tile | [Infinitary mark](images/promo.png), 440 × 280 |
| Website and support | <https://getinfinitary.com/> and <https://docs.getinfinitary.com/get-help/> |
| Privacy practices and reviewer notes | [Dashboard answers](privacy.md) |

Store text files put the item name on the first line and the description after the blank line.
The text uses catalog tags; Chrome calls `pt-BR`, `zh-Hans` and `zh-Hant` `pt_BR`, `zh_CN` and `zh_TW` in the package.
The screenshots show the real desktop app with a disposable Chrome profile.
Microsoft Edge installs the same Store item, after its own question, so it needs no listing in Microsoft's store; each description says it works there too.
The privacy policy linked in the dashboard is published by the docs site; check that the public URL serves the policy before submitting.

## First publication

1. The publisher signs in to their Developer Dashboard and registers and pays the developer fee if needed. With the publisher’s approval, a task browser can upload `infinitary-chrome-extension.zip` from the desktop release workflow’s `chrome-web-store` artifact, using **Add new item**. Use the inner ZIP if the Actions download wraps it. The workflow builds the upload but never sends it to Google.
2. Save the draft and record its **Item ID** and the public key under **Package → View public key**. This is [how Google assigns and exposes the identity](https://developer.chrome.com/docs/extensions/reference/manifest/key). The unpacked development ID is not a reservation. There is no private key to copy or store.
3. In the app source, put the returned public key in `src/chromeExtension/manifest.json` as a single Base64 line, and put the matching ID in `EXTENSION_ID` in `src/shared/ownChrome/wire.ts`. The ID supplies the native messaging allowlist and Add to Chrome destination. Leave `STORE_LISTED` false.
4. Use an ordinary signed desktop alpha that contains the matching identity. Build the unpacked extension from that same source with `node scripts/build-chrome-extension.ts --out <folder>`. The unpacked build retains the draft’s public key; the upload ZIP does not. In a disposable Chrome profile, open `chrome://extensions`, turn on **Developer mode**, and use **Load unpacked** to select that folder. Confirm its ID matches the draft and that it joins the alpha with the same wire version. Only packaged alphas can use the pre-publication gate; stable builds stay disabled. Until publication, Add to Chrome in an alpha may open a page that offers no installation.
5. After the install and join check, a task browser fills the draft from the table. Fill in the matching alpha version and download address and the unpacked extension package address in the reviewer notes, not the public listing. Never put test access in the public listing or the repository.
6. The publisher reads the listing and privacy certifications, confirms that they suit the submitted build, and submits the draft and reviewer instructions to Google. Retain this Store item for all later uploads.
7. When the public detail page offers installation for the exact Item ID, turn on `STORE_LISTED` in the public app source and ship a desktop release. Check installation and joining from the published listing in a disposable Chrome profile; do not enable it for stable builds against a draft or substitute the development ID.

## Update the same item

Increase `version` in `src/chromeExtension/manifest.json` above the last Store upload when the extension changes. It is Chrome's version, independent of desktop versions and `WIRE_VERSION`. Take the ZIP from a release built at the intended extension source, upload it to **Package** on the existing item, update disclosures and images if needed, and submit the new package for Google's review. Neither a push nor a desktop release sends an update to Chrome. After approval and publication, Chrome delivers it through its normal extension update mechanism. Desktop-only changes do not require a new Store upload.

If the app and the extension still speak the same wire version, they can run at different release ages. If either speaks a different wire version, the app refuses the connection before sending task commands, shows the version mismatch, and tasks use Infinitary's separate task browser without the person's Chrome sign-ins. It does not weaken the check or downgrade. Wire version 3 is the first whose extension says which browser it is in, so upload a build of that version or later before people turn on Edge. Coordinate a wire change with the Store review and desktop rollout; either version can arrive first, so a gap remains until both sides match.

To inspect the upload locally from a checkout with dependencies installed, run `node scripts/package-chrome-extension.ts <absolute-output.zip>`. The unpacked builder remains `node scripts/build-chrome-extension.ts --out <folder>` and uses the public key for the matching ID.
