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

Set `EVERWORK_ADMIN_PASSWORD` before starting the server to enable the operator CSV export. In Bash, you can enter it without showing it on screen.

```sh
read -r -s -p 'EverWork operator password ' EVERWORK_ADMIN_PASSWORD
export EVERWORK_ADMIN_PASSWORD
npm start
```

Open the [request export](http://127.0.0.1:3000/api/admin/requests.csv) and sign in as `everwork` with the password you set. The CSV includes the contact details, submitted service quantities and schedules, and saved estimate. User-entered cells that could be interpreted as spreadsheet formulas are prefixed with an apostrophe. The export is disabled when the password is unset. Access the export over HTTPS if serving EverWork beyond your local machine.

## Project structure

| Path | Purpose |
| --- | --- |
| `public/` | Customer service menu and quote builder |
| `public/pricing.mjs` | Service catalog and shared estimator |
| `server.mjs` | Static serving, request submission, SQLite storage, and operator export |
| `test/` | Pricing and request workflow tests |
