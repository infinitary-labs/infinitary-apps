# Infinitary on the Chrome Web Store

## Fill the item

| Dashboard field | Source |
| --- | --- |
| Language | English |
| Category | Productivity → Workflow & Planning |
| Name and description | [Listing copy](listing.md); the package supplies the name and the short summary from the catalog |
| Store icon | [`icon.png` at the root of the ZIP](../build/linux-icons/128x128.png), 128 × 128 |
| Screenshots, in order | [Settings](images/settings.png), then [consent](images/consent.png), both 1280 × 800 |
| Small promo tile | [Infinitary mark](images/promo.png), 440 × 280 |
| Website and support | <https://getinfinitary.com/> and <https://docs.getinfinitary.com/get-help/> |
| Privacy practices and reviewer notes | [Dashboard answers](privacy.md) |

The screenshots show the real desktop app with a disposable Chrome profile and a fictional site.
The privacy policy linked in the dashboard is published by the docs site; check that the public URL serves the policy before submitting.

## First publication

1. Use the `chrome-web-store` artifact from the desktop release workflow at the extension source being submitted. It holds `infinitary-chrome-extension.zip`; the Actions download can wrap it in another ZIP. Upload the inner ZIP to **Add new item**, not a development folder, an app installer, or a ZIP of the listing files. Use the publisher’s account for the dashboard; the workflow builds but never uploads to Google.
2. Save the draft and record its **Item ID** and the public key under **Package → View public key**. This is [how Google assigns and exposes the identity](https://developer.chrome.com/docs/extensions/reference/manifest/key). The unpacked development ID in the repository is not a reservation. There is no private key to copy or store.
3. Fill the item from the table and review the privacy certifications. Prepare a reviewer-only desktop build with the draft identity and the Store gate enabled in that build only; otherwise reviewers cannot connect from the current public app. Give Google access to that build and the draft together. The publisher submits the draft for review. Retain the same Store item for all later uploads.
4. Wire the returned public key into `src/chromeExtension/manifest.json` as a single Base64 line and its matching ID into `EXTENSION_ID` in `src/shared/ownChrome/wire.ts`. That one ID supplies both the native messaging allowlist and the app's Add to Chrome destination. Leave `STORE_LISTED` false until the actual public detail page opens and offers installation for that ID. Then set it true and ship an app release containing the change. Do not enable it against a draft or substitute the development ID. Check installation and joining from the published listing in a disposable Chrome profile.

## Update the same item

Increase `version` in `src/chromeExtension/manifest.json` above the last Store upload when the extension changes. It is Chrome's version, independent of desktop versions and `WIRE_VERSION`. Take the ZIP from a release built at the intended extension source, upload it to **Package** on the existing item, update disclosures and images if needed, and submit the new package for Google's review. Neither a push nor a desktop release sends an update to Chrome. After approval and publication, Chrome delivers it through its normal extension update mechanism. Desktop-only changes do not require a new Store upload.

If the app and the extension still speak the same wire version, they can run at different release ages. If either speaks a different wire version, the app refuses the connection before sending task commands, shows the version mismatch, and tasks use Infinitary's separate task browser without the person's Chrome sign-ins. It does not weaken the check or downgrade. Coordinate a wire change with the Store review and desktop rollout; either version can arrive first, so a gap remains until both sides match.

To inspect the upload locally from a checkout with dependencies installed, run `node scripts/package-chrome-extension.ts <absolute-output.zip>`. The unpacked builder remains `node scripts/build-chrome-extension.ts --out <folder>` and uses the public key for the matching ID.
