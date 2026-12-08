# Pawlaroid · Phase 1

A local, responsive storefront prototype for a single personalized white T-shirt. It uses browser-native JavaScript, Canvas, and IndexedDB. The Node server serves the frontend files and supports direct links to the storefront routes.

## Run locally

Requires Node.js 22 or newer and a modern browser with IndexedDB and Canvas support. No credentials are required.

```sh
npm ci
npm start
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). To use a different port, run `PORT=4180 npm start`. Site data is scoped to the browser profile and origin, including the port.

Select **Start with a photo**, upload a JPEG, PNG, or HEIC/HEIF, choose a photo orientation and adjust the crop. Select **Looks good**, choose a size, and save the shirt. Open the bag to edit the design, change its quantity, or acknowledge the terms and final-sale policy and continue to checkout. With no Stripe key configured, the site uses simulated checkout. Cancel returns to the bag.

## Deploy the storefront to Vercel

Run `npm run build` to generate the non-commercial design demo in `dist/`. It includes the photo editor, HEIC support, tee preview, and a photo privacy page. The Vercel configuration handles direct links and page refreshes.

From this project folder, sign in with `vercel login` and link the folder to the Pawlaroid project with `vercel link`. Run `vercel deploy` for a preview and `vercel deploy --prod` to publish. Add `pawlaroid.co` under the project's Domains settings or use `vercel domains add pawlaroid.co <project>`. Follow the DNS values shown for that project and keep any existing email records in place.

The static demo has no pricing, cart, or checkout. The local Node app retains the storefront workflow. Its Stripe server expects a private persistent filesystem.

Vercel production builds always include pricing, the bag, and the policy pages. For other builds, set `PAWLAROID_BUILD_MODE=storefront` to include them. Vercel serves the storefront from `dist` and routes checkout and storefront configuration requests to `api/checkout.js`. The storefront uses simulated checkout until Stripe is configured for that deployment.

## Stripe Checkout

Start with a Stripe test key. Set these values through the host's secret configuration or an ignored local file loaded by `node --env-file=.env server.mjs`.

| Setting | Value |
| --- | --- |
| `STRIPE_SECRET_KEY` | Server-side Stripe secret or restricted key with Checkout Session access, for the intended mode |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the endpoint in the same mode |
| `PAWLAROID_PUBLIC_URL` | Storefront origin, such as `http://127.0.0.1:4173` in test mode, or the public HTTPS storefront URL in live mode |
| `PAWLAROID_ORDER_DIR` | Private, persistent directory for artwork and order records outside any web root |
| `STRIPE_AUTOMATIC_TAX` | `true` to use configured Stripe Tax or `false` according to the approved tax setup |
| `STRIPE_PAYMENT_METHOD_CONFIGURATION` | Pawlaroid’s Stripe payment method configuration ID for guest checkout, with Link turned off. Set the corresponding test or live ID for each environment. |
| `PAWLAROID_BIND_HOST` | Optional listen address for the deployment environment. Defaults to loopback. |

Subscribe `/api/checkout/webhook` to `checkout.session.completed` and `checkout.session.async_payment_succeeded`. For local test mode, forward those events with Stripe CLI and use the signing secret it displays. Complete a test checkout and confirm that the customer return shows payment received and all three private records share the same order ID.

The cart shows the merchandise subtotal and leaves shipping and tax to checkout. The server sets U.S. shipping to $5.99 for merchandise subtotals of $100 or less and to $0 above $100. Stripe Checkout displays the calculated rate before payment.

Acknowledging the policies in the bag starts a private temporary upload of the three files on Vercel. Stripe Checkout validates the files and creates a session. A confirmed payment archives the original file byte for byte, the processed print PNG, and the front tee mockup. The order folder holds `line-01-original.<ext>`, `line-01-print.png`, and `line-01-preview.png` for the first design, with a numbered set for each additional design. The adjacent `.artwork.json` maps the archived files to each line. The `.order.json` stores order details and the policy acknowledgment. Older orders include archive paths directly in `.order.json`. Print PNGs include the Polaroid frame and are sized for 300 DPI within the configured 4 × 4 inch envelope. The 800 × 800 mockup is for reference. A small original can still limit print detail.

For manual fulfillment, match the order ID to its `.payment.json` and send the corresponding print PNG and variant details to the supplier. Use the Stripe session for shipping details. A stored order record alone does not indicate payment. Original uploads can contain location or other photo metadata, so keep them private unless the supplier specifically needs the original. Older cart designs need the original photo uploaded again because the editor did not always keep it.

For new orders, download `fulfillment-sheet.html` from the artwork folder and open it in a browser. The sheet works offline and shows a tee thumbnail, size, orientation, quantity, and exact print filename for each design. The numbered rows match the design labels in Stripe Checkout. The sheet is written after confirmed payment and archival, and is deleted with the other artwork when its retention period ends.

The customer receipt shows an order number based on the confirmed payment minute in Detroit time and the first three letters of the customer’s email address. Production artwork for new orders goes directly in `checkout/live/<order number>/`. If two orders share a number, subsequent orders use a subfolder named after their internal ID. The lookup in `checkout/live/order-numbers/<order number>/` gives the exact artwork path for each indexed order, including orders archived before the folder naming change. The receipt fetches contact details from Stripe and requires the original Checkout Session credential to read those details or the preview images.

### Storage and hosting

On Vercel, connect a **private** Blob store to the project. Use separate stores for Preview and Production so customer data stays separate from sandbox orders. Vercel sets `BLOB_READ_WRITE_TOKEN` in the connected environment. Customer photos upload directly to private Blob with a short-lived token restricted to one path and file size. Temporary upload blobs have a two-day TTL. Opening payment protects the referenced uploads for at least two weeks from checkout preparation. The scheduled job extends protection if a payment still needs the files and reconciles missed Stripe webhooks. Once checkout is terminal, the staged blobs expire under their last TTL. Archived files and JSON records are stored under `checkout/test/` or `checkout/live/`, with write-once paths for retried requests.

Configure `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `STRIPE_AUTOMATIC_TAX` on Vercel. Preview deployments can derive their return URL from `VERCEL_URL`; set `PAWLAROID_PUBLIC_URL=https://pawlaroid.co` for Production. Add the Stripe webhook at `/api/checkout/webhook` on the matching deployment. After an end-to-end sandbox test, set `PAWLAROID_ENABLE_LIVE_CHECKOUT=true` in Production with the live key and live webhook signing secret. Preview deploys cannot activate live checkout.

### Customer confirmation email

To enable Gmail sending, sign into `hey.pawlaroid@gmail.com`, enable 2-Step Verification, and create a [Google app password](https://myaccount.google.com/apppasswords). Save it in Vercel under the production project’s environment variables as a sensitive value named `PAWLAROID_GMAIL_APP_PASSWORD`, then deploy. Keep the app password out of Git and chat. New Stripe sessions created with that setting send an HTML and plain-text order summary after payment and artwork archival. The HTML email includes small inline copies of the tee mockups and a private receipt link for the full previews and delivery details. Use a customer-controlled test address to verify delivery after enabling the sender.

New orders also email `hey.pawlaroid@gmail.com` once payment is confirmed and the fulfillment sheet is saved. The email includes the order summary and thumbnails, the artwork folder name, and buttons for Stripe payments and Vercel Blob.

To send customer confirmations through Resend, [verify the `pawlaroid.co` sending domain](https://resend.com/docs/dashboard/domains/introduction), create a sending API key for that domain, and save it as the sensitive Production variable `PAWLAROID_RESEND_API_KEY` in Vercel. After deployment, confirmations come from `orders@pawlaroid.co` and replies go to `hey.pawlaroid@gmail.com`. Keep the Gmail app password configured for the fulfillment email. Customer confirmations continue through Gmail on deployments without a Resend key.

The private `checkout/live/customer-confirmation/` and `checkout/live/fulfillment-notification/` records track customer and fulfillment deliveries independently. Stripe retries and the pending artwork job retry explicit SMTP rejections. If the mail connection fails after the provider may have accepted the message, the claim stays in place to prevent a duplicate. For a claim without a matching sent record, check Resend’s email logs or Gmail’s Sent folder using the order number before clearing the claim to permit the next scheduled retry.

To try the archive without Stripe locally, start the Node app with `PAWLAROID_ORDER_DIR="$PWD/orders" npm start`, upload a new photo, and place a simulated order. Demo records are marked `checkoutMode: "demo"` and have no payment record.

For a self-hosted Node server, set `PAWLAROID_BIND_HOST=0.0.0.0` and point `PAWLAROID_ORDER_DIR` to a mounted persistent disk outside the web root. Restrict operator access and apply the approved retention policy to saved orders. The disk's `.staged/` folder holds temporary uploads. Keep referenced staged files available until payment settles. The local filesystem has no automatic staged-file expiration.

### Artwork retention and delivery

Set a generated secret as `CRON_SECRET` in the Vercel production project. Its daily job runs at 09:00 UTC and purges Pawlaroid’s order artwork 60 days after confirmed delivery. Orders awaiting a delivery date or on an active support hold keep their files. Order and payment records are retained separately. Confirm the supplier’s deletion process before relying on the same schedule for its copies.

Use a privileged environment with `BLOB_READ_WRITE_TOKEN` and `PAWLAROID_ARTWORK_MODE=live` (or `test` for sandbox). For local disk, set `PAWLAROID_ORDER_DIR` instead. Import each actual delivery timestamp from the carrier or enter it via the command below. Place a hold before artwork is due for cleanup if an issue is unresolved, then release it when resolved.

```sh
node manage-artwork.mjs delivered ORDER_ID 2026-12-08T16:05:00-05:00
node manage-artwork.mjs hold ORDER_ID
node manage-artwork.mjs release ORDER_ID
```

To review archives created before payment by older deployments, run `node manage-artwork.mjs audit-legacy` with the matching Stripe key. It reads Blob filenames and checkout status without downloading artwork. After reviewing the results, `node manage-artwork.mjs purge-legacy ORDER_ID` rechecks that Stripe shows an expired, unpaid session before deleting the three artwork types. Orders with missing or ambiguous Stripe records require manual review. Self-hosted operators can schedule `node manage-artwork.mjs purge-delivered` daily.

### Verify the Google Drive connection

Set `PAWLAROID_DRIVE_FOLDER_ID` to the ID of the fulfillment folder on a Workspace Shared Drive and `GOOGLE_APPLICATION_CREDENTIALS` to the path of the service account JSON key. For local use, put those settings in the ignored `.env.drive.local` file and keep the JSON key in the ignored `.secrets/` folder. Run `npm run drive:check`. It checks that the service account can access the destination and add files. It does not create folders or upload customer files.

## Configuration

Edit [src/config.js](src/config.js) to set the product name, price in minor units, currency, sizes and measurements, quantity cap, prototype batch count, upload limits, zoom range, frame proportions, print envelope, target DPI, and chest placement. The price shown in the prototype is $35 USD. The working print envelope is 4 × 4 inches at 300 DPI, with soft warnings for low effective resolution.

The browser stores the original photo, normalized crop settings, selected size, and separately rendered artwork PNG. The mockup layers that artwork geometry over the supplied blank front. The production file format, color requirements, and physical output still need printer verification. Clear this site's browser data to delete local photos and orders. This does not delete server archives.

## Checks

```sh
npm test
npm run test:e2e
```

The browser test needs installed Chrome and loopback access. Set `CHROME_PATH` to point to another Chrome executable, `TEST_PORT` to override port 4174, or `PAWLAROID_SCREENSHOTS` to a directory for optional screenshots. The test launches its own server and uses a temporary Chrome profile.

- Unit tests cover crop ratios and bounds, frame dimensions, and JPEG/PNG header parsing.
- The Chrome test covers desktop and 320 px mobile emulation, unsupported and corrupt images, oversized dimensions, EXIF rotation, square PNGs, both orientations, reset, mouse/touch/keyboard panning, browser history, size gating, cart edit, quantity, removal, refresh persistence, checkout cancellation, and simulated confirmation.
- Scripted timing measures the local automation path. The under-two-minute customer target still needs a timed human usability session.

## Customer policies

The seven Markdown documents in `legal/docs/policies/` supply the public policy copy. The server renders them at startup and removes HTML comments before serving the content. Update those source files and restart the server to preview policy edits. Footer links point to the section anchors on `/policies`. Both size guides use the inch and centimeter measurements in `src/config.js`.

Changing the cart or reloading the app requires a fresh checkout acknowledgment. A simulated order records the policy version, acknowledgment timestamp, and order-item snapshot in the browser.

## Policy launch requirements

- Approve all policy copy and effective dates. Verify the registered operator name, jurisdiction, business contact details, and use of the Pawlaroid name before publication. The optional legal operator name in `src/policies.js` is unset.
- Confirm launch destinations, rates, taxes, carriers, production and transit windows, batch timing, and any customs handling. Configure the real checkout disclosures, delay notifications and refunds, package claims, and quality-claim workflow after approval.
- Verify launch sizes and measurements for the exact white blank and fulfillment location. Confirm the fabric and care instructions against the physical sample and garment label.
- Verify actual vendors, international processing, tracking and applicable privacy choices, retention and deletion by data type, vendor copies and backups, and how support handles privacy requests. Update the draft to match production practices.
- Configure and test live Stripe, the public HTTPS storefront, the webhook endpoint, and persistent storage before taking real payments.

## Outstanding decisions

- Supply a dedicated mobile hero if desired. The prototype uses a responsive crop of the supplied desktop image.
- Approve product pricing, size variants and measurements, frame proportions, and placement. Confirm the physical print envelope, quality threshold, file format, and color requirements with the printer.
- Approve shipping, tax, returns, privacy and retention, terms, and support contact before launch.
- Test on physical phones and Safari before launch. HEIC conversion runs locally in the browser with [heic-to 1.6.7](https://github.com/hoppergee/heic-to/tree/v1.6.7), licensed under LGPL-3.0. The shop is browser-local and concurrent editing across tabs is outside this prototype.

## Files

- `index.html`, `src/style.css`, `src/app.js` — storefront, customization, bag, and simulated checkout.
- `src/config.js`, `src/image.js`, `src/storage.js` — product settings, image geometry/export, and IndexedDB.
- `assets/` — supplied logos, hero, blank mockups, and print references.
- `server.mjs`, `package.json`, `.gitignore` — local development setup.
- `test/image.test.mjs`, `test/journey.mjs` — crop geometry and browser journey tests.
