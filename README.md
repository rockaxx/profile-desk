# Profile Desk

Desktop pilot for manual browsing in isolated Brave, Google Chrome and Tor Browser profiles. The workspace uses Electron.

## Install a release

Download a package from [GitHub Releases](https://github.com/rockaxx/profile-desk/releases).

- **Windows x64** — extract the entire ZIP and open **Profile Desk.exe**.
- **Mac with Apple Silicon** — open the **macos-arm64.dmg** and drag **Profile Desk** to **Applications**.
- **Mac with Intel** — use the **macos-x64.dmg**.

Release packages include Electron. Windows builds have no publisher signature. Mac builds are signed ad hoc and lack Apple notarization. Your system may prompt for approval.

## Run from source

Install Node.js 22.12 or newer.

    npm ci
    npm start

Create a profile, select Direct, HTTP, HTTPS or SOCKS5, and save it. Use **Test connection** to see the observed exit IP and round-trip check time. **Open** lists the preferred browser first. Brave and Google Chrome support automatic setup. Chromium and Microsoft Edge require manual installation. Each browser has its own data directory. Profile Desk keeps the gateway running until that browser instance quits. On Mac, use **Command-Q** to quit the instance before editing the profile.

**Install & Open** installs only the selected browser and opens the requested profile. Downloads use the regular internet connection. On macOS, Profile Desk looks in /Applications and ~/Applications, downloads the publisher's universal DMG if needed, verifies its Developer ID and Gatekeeper approval, and installs in ~/Applications. Windows uses WinGet from Microsoft App Installer. Approve Windows prompts if required. When setup fails, install the browser manually and retry Open.

Proxy credentials are encrypted via Electron safeStorage (Windows DPAPI or macOS Keychain). Brave and Chrome have separate data folders for each profile. Existing Chrome profiles retain their cookies. Removing a profile leaves its browser data on disk.

**Advanced** stores startup tabs, a note, window size, device scale, preferred web languages, WebRTC IP handling, default location permissions and graphics privacy settings per profile. Browser language preferences affect web languages. Chrome's UI language follows the platform. Graphics privacy can block WebGL, Canvas pixel readback or both.

Use the shield button to run **Network & Privacy Diagnostics**. IPv4 is checked through ipify with ipinfo as a backup. IPv6 is checked separately through ipify. Browser values come from an isolated local browser sample. A private DevTools pipe applies the optional QA User-Agent, time zone and simulated location to the local sample page. The DNS check compares a reserved test hostname against Chrome NetLog and the local proxy gateway. The WebRTC check samples ICE candidates without a STUN server. These checks describe the sample and do not rule out other resolver or WebRTC paths.

The **Last check** column shows the country, state or region, city and ZIP or postal code for the measured IP. Profile Desk uses location fields from IPinfo when available. Otherwise it looks up the measured IP through the same profile connection using [IPinfo](https://ipinfo.io/) with [FreeIPAPI](https://freeipapi.com/docs/api-reference/api-introduction) as a backup. IP locations are approximate. Missing fields appear as a dash. Lookup failures do not block opening a browser or rotating a Tor circuit.

## Tor profiles

From **Profiles** or **Connections**, choose **New profile → Connection → Tor** (or edit an existing profile's connection). Pick a preferred browser and exit region, then save. **Open** lists **Tor Browser**, **Brave via Tor** and **Google Chrome via Tor** with your preferred browser first.

All three modes use the network client and GeoIP files from [Tor Browser](https://www.torproject.org/download/). Missing prerequisites or a failed IP check block launch. There is no direct fallback.

On macOS, Profile Desk looks in **/Applications** and **~/Applications**. If Tor Browser is missing, saving a Tor profile automatically downloads the stable universal DMG from Tor Project over your regular internet connection. **Test connection** and **Open** also start or retry setup. Profile Desk checks SHA-256, the Tor Project Developer ID signature and Gatekeeper approval before installing in **~/Applications**. Setup keeps existing installations intact. On Windows, install Tor Browser on the Desktop or in **%LOCALAPPDATA%/Programs/Profile Desk/Tor Browser**.

**Test connection** checks the active Tor connection without rotating it. For a closed profile, it starts a temporary Tor process, checks the exit IP and location, then stops the process without launching a browser. The next launch can use another IP.

New profiles default to **United States only**. This restricts exit selection to US relays according to Tor GeoIP and checks the sampled IP before launch. Sites may use different location databases. **Any country** leaves selection to Tor and is the default for older entries. Restricting exits can reduce anonymity and availability.

**Rotate IP** requests fresh circuits for the open profile, waits for Tor to apply the request and checks the exit again. Tor can delay rotation or choose the same IP. The displayed sample can differ from a site's IP, especially with Tor Browser's site isolation. Existing Brave or Chrome gateway connections close, which can interrupt transfers. Reload tabs after rotation. Existing Tor Browser connections can remain active. Use **New Circuit for this Site** there if needed. Rotation keeps cookies and signed-in sessions.

Each Tor profile has its own Tor process and separate browser data under the workspace's tor-profiles folder. The installed browser's existing profile and bridge settings are separate. Closing the browser stops its managed Tor client. Removing the profile leaves local data intact. Android and SSH tools remain available on regular profiles only.

**Privacy warning** — [Tor Project recommends Tor Browser](https://support.torproject.org/tor-browser/security/using-tor-with-other-browsers/). Brave and Chrome route web requests over Tor through a local proxy with remote DNS and restrictions on WebRTC UDP. Both retain cookies and can still expose identifying information. This does not provide system-wide routing.

## Proxy list import

Click **Import proxies** on Profiles or Connections. Paste one proxy per line, up to 500, and select the default type for entries without a scheme. HTTP, HTTPS and SOCKS5 are supported. The preview masks passwords, lists parsing errors and checks duplicates against the saved profiles and the current batch. Duplicate checks include the type, normalized host, port, username and password. Turn off **Skip duplicates** to keep repeated entries.

Supported entries include `host:port{Remark}`, `host:port:username:password{Remark}`, `socks5://host:port[https://provider.example/change]{Remark}`, `http://[2001:db8::1]:8000[https://provider.example/change]{Remark}` and `socks5://username:password@host:port[https://provider.example/change]{Remark}`. Both suffixes are optional. URL credentials support percent-encoding. An explicit `socks5h://` scheme is accepted as SOCKS5.

Each imported entry creates a profile. Its remark becomes the profile note and, when present, the profile name. Passwords and Change IP URLs are encrypted using safeStorage. Change IP URLs are stored for the profile and can be replaced or removed in its editor. Importing does not call these URLs. Any invalid line or encryption error cancels the entire import.

## Android Emulator

On Windows x64 or macOS, open **Open in Android**, review and accept the Android SDK license in the dialog, then click **Install Android tools**. The installer runs in the background and streams its output into Profile Desk. It downloads verified command-line tools and Java if needed, then installs the emulator, Platform-Tools and an Android 35 Google Play system image. It creates **Profile_Desk_Pixel**. On Windows, the optional Hypervisor Platform setting can request UAC approval. Restart Windows if prompted.

You can also install **Android Emulator** and **Android SDK Platform-Tools** with Android Studio's SDK Manager. In **Device Manager**, create a virtual device. If Google Chrome is missing, install it from the Play Store on a device with a Google Play system image.

In Profile Desk, click the phone icon (**Open in Android**) on a profile. Pick an AVD and click **Open Chrome**. You can supply a local development URL or leave the field blank to open Chrome. The launcher maps the host's IPv4 loopback to the emulator's **10.0.2.2** alias. Use a local server listening on IPv4, for example **http://localhost:3000/**. The first local startup URL from the desktop profile is suggested when available.

New emulator sessions open in the Profile Desk viewer. Click or drag the image to tap or swipe, or use Back, Home and the text controls. **Stop Android** shuts down the selected virtual device. An emulator already opened externally may still have a separate window. Stop that session and open it again for the embedded view alone.

Android Chrome stores its browsing data in the selected AVD. Proxied profiles set an Android system HTTP proxy through an ADB tunnel to the profile's HTTP, HTTPS or SOCKS5 gateway. Chrome starts with a fresh IP check. Compare its result with the gateway IP shown above the viewer. This routes Chrome's web requests. Other Android apps may use their own network settings. **Stop Android** clears the managed proxy. Local QA URLs are available in Direct profiles. For isolated mobile sessions, use a different AVD for each session. Profile Desk looks for the SDK in its default location or via **ANDROID_HOME** and **ANDROID_SDK_ROOT**.

Use **Screen zoom** and **Expand viewer** to enlarge Android. **Phone-size browser** opens Brave or Chrome in a small window with the profile's existing connection and browser data. It starts without an Android SDK or emulator.

The connection check contacts [ipify](https://www.ipify.org/) through the same local proxy gateway Chrome uses. If that check fails, it tries [ipinfo](https://ipinfo.io/) through the same gateway. Each service has a ten-second request limit. Authentication rejection stops the check immediately. A backup result identifies its service and retains the first failure in a tooltip and diagnostics. Proxy tunnel errors include available SOCKS destination error codes. Proxied profiles block launch if both checks fail, and are launched with a fixed gateway and no direct fallback for proxied web requests. This setting applies to browser web requests and does not serve as an operating-system VPN or firewall.

## Development

    npm test
    npm run test:desktop
    npm run package

Run packaging on the target OS and architecture. This produces an unpacked app in dist. Public macOS distribution requires signing and notarization.

## Design credits

[Tabler UI](https://github.com/tabler/tabler) (MIT), [Tabler Icons](https://github.com/tabler/tabler-icons) (MIT), and [Inter](https://github.com/rsms/inter) (SIL Open Font License) are used in the desktop interface. The workspace layout and colors are customized for Profile Desk. See the [third-party notices](THIRD_PARTY_NOTICES.md).
