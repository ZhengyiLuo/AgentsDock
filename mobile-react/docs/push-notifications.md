# Task completion push setup

## Architecture and status

The app registers an Expo push token with each compatible authenticated server
when connecting. After a successful `turn_finished` event is committed, that
server queues a title-only completion alert and delivers it to Expo over HTTPS.
Expo forwards it to APNs or FCM. The app does not need to poll or keep a background
WebSocket running. Imported, interrupted, failed and internal turns do not send
success alerts. Existing Agent-authored priority notifications remain separate;
this remote transport currently covers successful chat-turn completion only.

Completion titles use `<chat name> · Task complete` (or the selected app language).
Local provider approval/input notices use `<chat name> · Action required`; this
does not add remote action-request delivery or change Agent-authored priority.
Registration waits for the saved language to load. Changing the app language
updates the currently connected compatible server, with serialized writes to
prevent an older language update overwriting the newest selection. Other or
offline servers receive the current language when the app connects again. Already
delivered OS notifications keep their original text.

Publisher credentials belong in EAS, **not in self-hosted servers or app source**.
The current direct-to-Expo sender assumes Expo's optional access-token enforcement
is disabled. Enabling that setting requires a separately authenticated trusted
relay; do not distribute a publisher-wide Expo access token to user servers.

Setup is incomplete until both platform credentials below are configured and the
real delivery matrix passes. Expo HTTP 200 is not delivery success: inspect the
ticket and later receipt. A token can exist while Expo returns `InvalidCredentials`.

## iOS

From `mobile-react`, run:

```sh
npx eas-cli credentials --platform ios
```

Select `development`, log in to the Apple Developer account in the local terminal,
then choose **Push Notifications: Manage your Apple Push Notifications Key** to
create or associate an APNs key with `com.zhengyiluo.ZenithDock.dev`.
Repeat the association for `production` / `com.zhengyiluo.ZenithDock` before release.
App Store Connect upload keys are not APNs keys. Never paste passwords, 2FA codes
or private keys into chat or commit them.

Keep the existing `expo-notifications` config plugin and valid provisioning with
the push entitlement. Rebuild the native app if entitlements or provisioning change;
Metro reload cannot change them. Dev installs must retain the `.dev` identifier.

## Android

Create/select the publisher's Firebase project, enable FCM v1, and register both
Android package identifiers: `com.zhengyiluo.agentsdock` and
`com.zhengyiluo.agentsdock.dev`. Download each package's `google-services.json`
outside the repository. Supply the matching file during native prebuild:

```sh
AGENTSDOCK_APP_VARIANT=development \
AGENTSDOCK_GOOGLE_SERVICES_FILE=/absolute/private/path/google-services.json \
npx expo prebuild --platform android
```

Create the Firebase service-account credential using Firebase's supported FCM
setup, and upload it using `npx eas-cli credentials --platform android` under the
FCM v1 push credentials menu for the corresponding build profile. This private
service-account JSON must never be put in `googleServicesFile`, app assets, or Git.
Use the existing Android build/signing pipeline after prebuild. An already-built
APK without Firebase native configuration needs a new native build.

## Server and privacy

- Upgrade each connected server to the push-capable version. Older versions
  cannot send remote completion notifications; a mobile update alone is not enough.
- Registration requires the exact native server-token header, verified server
  identity, OS notification permission, and a valid Expo token format. Browser
  requests, anonymous registration and arbitrary webhook URLs are rejected.
- Expo/APNs/FCM receive the chat title, a fixed completion sentence, a device push
  token and opaque chat/profile/server identifiers. No conversation body, server
  URL, server access token or Agent credentials are sent. Review the public privacy
  policy and store privacy disclosures before release.
- Subscriptions live in an owner-only `mobile-push.sqlite3` under server state.
  They expire after 60 days without registration renewal. Removing a reachable
  profile revokes its subscription; offline removal is best effort, so notices
  may continue until that server processes revocation or the lease expires.
- The persistent outbox is capped at 2,048 pending deliveries and expires rows
  after 24 hours. Retries back off and are bounded. Invalid device receipts remove
  the subscription. Credential errors stop that destination until re-registration.
- Queue persistence and the chat log are separate transactions: process failure
  between them can omit an alert. Ambiguous network acceptance can produce duplicate
  OS deliveries. Foreground/presented-message deduplication is best effort, not an
  exactly-once transport. OS permissions, Focus, channel settings, device policies,
  and provider availability still control banners and sound.
- Android force-stop is different from swiping away the app: it can prevent push
  until the app is reopened. Devices without Google Play services need a separate
  vendor push strategy. Do not promise universal Android delivery from FCM alone.

## Acceptance matrix

For iOS and a Google Play-enabled Android device, use an isolated test chat:

1. Enable OS notifications, connect and verify authenticated registration.
2. Finish a real task while foregrounded: one banner with the chat title.
3. Start a task, go Home, then finish it: receive a remote alert without reopening.
4. Close the app normally, finish another task from another client: receive an alert.
5. Tap the alert: launch/select the correct server and chat, without marking other
   unread chats read. Repeat after cold start and after switching servers.
6. Test denied/re-enabled permission, token rotation, removed profiles, temporary
   server-to-Expo failure, and Expo credential rejection without blocking chat sync.

`simctl push` validates OS presentation/navigation only. It bypasses Expo, APNs
credentials and the server, so it cannot pass steps 3 or 4's remote-delivery boundary.

### iOS simulator navigation checks

Use a Dev installation and an isolated test server. Select a different chat before
opening a notification, and verify the target chat's content and selected session
identity afterward; simply seeing the app open is not a routing assertion.

For an injected remote notification, put the routing object inside the top-level
`body` dictionary, alongside `aps`. Expo's iOS notification serializer reads
remote data from `userInfo["body"]`; putting `profileId`, `serverIdentity` and
`sessionId` at the root shows an alert but loses the navigation data. This wrapping
is only for raw APNs simulator fixtures. Real Expo send requests still use `data`.

When a Debug app loads JavaScript from Metro on a non-default port, passing
`-RCT_jsLocation` to `simctl launch` configures only that launch. Persist the Dev
simulator's Metro address before testing launch from a terminated state:

```sh
xcrun simctl spawn booted defaults write com.zhengyiluo.ZenithDock.dev RCT_jsLocation -string 127.0.0.1:8087
```

Use the port of the running Metro instance. This is a local Dev environment setting,
not a production configuration change. A release app must load its embedded bundle.
Clear old test notifications before each case so notification grouping does not
turn the first tap into an expand action. Some simulator Notification Center states
require a right swipe to open; record that distinction instead of claiming a tap
was verified. Native UI automation cannot establish real APNs/FCM delivery.

References: [Expo setup](https://docs.expo.dev/push-notifications/push-notifications-setup/),
[delivery and receipts](https://docs.expo.dev/push-notifications/sending-notifications/).
