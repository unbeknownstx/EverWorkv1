# EverWork

EverWork is a commercial cleaning service menu and quote request builder for an independent operator in Southern California. Customers can combine floor buffing, stripping and waxing, custodial cleaning, pressure washing, high dusting, and small handyman jobs in one request.

## Run locally

Use Node.js 24 or newer. EverWork uses the built-in Node HTTP server and SQLite, so there are no dependencies to install.

```sh
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Set `HOST` or `PORT` when the server needs to listen on a different address or port.

```sh
npm test
```

## Set service pricing

Edit [public/pricing.mjs](public/pricing.mjs) to update service names, descriptions, unit rates, minimums, and quantity limits. The included amounts are sample prices in US cents. Each estimate uses the unit rate multiplied by the requested quantity or the service minimum, whichever is higher. Recurring custodial estimates cover four weeks of visits.

Restart the server after editing the catalog. The customer view and the server use the same pricing rules. The quote builder suggests services using built-in rules. Customers submit an estimate and contact information for follow-up. Payment, live AI, and contractor dispatch are outside this version of the app.

## Review submitted requests

The server recalculates every estimate before saving it. It returns a reference number after the request has been saved in SQLite. The default database is `data/everwork.sqlite`. Set `EVERWORK_DB` to use a different path. Keep this file to retain your requests across restarts.

Set `EVERWORK_ADMIN_PASSWORD` before starting the server to enable the operator workspace and CSV export. In Bash, you can enter it without showing it on screen.

```sh
read -r -s -p 'EverWork operator password ' EVERWORK_ADMIN_PASSWORD
export EVERWORK_ADMIN_PASSWORD
npm start
```

Open the [request export](http://127.0.0.1:3000/api/admin/requests.csv) and sign in as `everwork` with the password you set. The CSV includes the contact details, submitted service quantities and schedules, and saved estimate. User-entered cells that could be interpreted as spreadsheet formulas are prefixed with an apostrophe. The export is disabled when the password is unset. Access the export over HTTPS if serving EverWork beyond your local machine.

## Find and contact prospects

Open the [operator workspace](http://127.0.0.1:3000/operator) with the same username and password. Enter a US city or ZIP code, select a business category, and search up to 50 miles from the location. EverWork samples OpenStreetMap listings within the radius and displays business contact fields when the listing publishes them. Use the contact filter to find listings with an email or phone number. Coverage varies by area.

Save prospects to the SQLite database. The workspace tracks **Saved**, **Contacted**, and **Do not contact** stages. A saved prospect can include a previous service provider, the documented USD amount when available, and the link to the record.

The Public contracts view looks up federal janitorial awards from USAspending.gov by California city or supported Southern California county. It shows the place of performance, provider, current award amount, and source. An award can cover multiple sites or years. Use the source record to verify a property match before attaching it to a prospect.

Open a saved prospect to prepare an editable email draft or review a call script. Set `EVERWORK_QUOTE_URL` to the public URL of your customer site to prefill the link in email drafts. Opening a draft or phone dialer hands the action over to your own email or phone app. The workspace disables these actions for prospects marked **Do not contact**.

Searches run on demand against public providers. Cloud environments with an outbound proxy can start the server with `NODE_USE_ENV_PROXY=1 npm start`. To configure your own directory endpoints or identify your deployment to the map providers, set `EVERWORK_NOMINATIM_URL`, `EVERWORK_OVERPASS_URL`, or `EVERWORK_DISCOVERY_USER_AGENT`.

## Project structure

| Path | Purpose |
| --- | --- |
| `public/` | Customer service menu and quote builder |
| `public/pricing.mjs` | Service catalog and shared estimator |
| `views/operator.html` | Operator lead finder and saved prospects |
| `lead-discovery.mjs`, `lead-awards.mjs` | Business listing and federal award lookups |
| `server.mjs` | Request submission, SQLite storage, and operator APIs |
| `test/` | Pricing, request, operator, and provider tests |
