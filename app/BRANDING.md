# White-label booking

In **Settings → Branding & embed**, turn on custom branding, enter your business name, upload a logo and pick an accent and background. Saving changes the public booking link, scheduler, booking confirmation and join lobby. New calendar invitations use the business name. Meeting rooms and personal confirmation links still open on the redMeet service.

## Put booking on an existing website

1. Enter the exact site in **Websites for embedding**, for example `example.com`. Add `www.example.com` on its own line if both serve pages. Use HTTPS. A path such as `/book` stays in the website editor.
2. Save branding. Use **Copy HTML** next to the matching site.
3. Paste the iframe into an HTML block on the website and publish. If your site restricts frames, allow `https://meet.redbtn.io` in its `frame-src` policy. If a builder renders previews on a different domain, check the published site.
4. Keep the usual booking link as a fallback. Changing the public slug requires copying the new HTML. Removing a site or turning branding off disables its embed.

The widget shows a calendar immediately for one meeting type and a chooser for multiple types. It uses the same availability and booking endpoints as the standalone scheduler. No DNS change or external JavaScript is required. The embed does not provision DNS aliases or certificates.

## Access and operations

Personal redSuite access or a personal redAuth entitlement for product `redmeet` with key `redmeet.premium` unlocks the feature. A comp is a manual grant with its own stable grant ID, no subscription and no account-level change. Grant or revoke via the redAuth entitlement store. Only a live, in-scope entitlement is honoured. Expiry restores standard pages and disables embeds while retaining the design.

The editor uses the session-scoped `/api/v0/branding` endpoint. The public profile accepts an optional `site` query and returns a relative `embedPath` only when the requested site is allowed. The widget checks the host's access and exact saved origin again. Only the widget path can carry a single HTTPS frame ancestor. Confirmation, room, dashboard and standard booking links stay outside frames. Never expose host documents, site lists, account data or calendar details to the embed.
