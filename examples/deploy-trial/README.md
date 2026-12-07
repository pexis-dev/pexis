# Deploy trial

A small Pexis site for checking that Pexis really works on a host: pages, a form, the CSRF check, static files, the Markdown version, MCP, a live region, a streamed page and, optionally, a database. The same site and the same checks on every host (PEX-60).

`scripts/smoke.mjs` checks a deployed copy from the outside, as visitors, crawlers and agents reach it:

```bash
node scripts/smoke.mjs https://the-deployed-address [--database]
```

It exits 1 if anything fails, and says what. `--database` also saves a note and reads it back five times, which only a real database passes on a host with several instances.

Three trials cover the ways Pexis runs:

1. **Cloudflare Workers**: the strictest runtime (no Node.js, at the edge), without a database and then with D1.
2. **Google Cloud Run**: the app as an ordinary Node server in a container. The same image runs on Azure Container Apps, AWS App Runner or ECS, Fly, Render and Railway, so this one trial stands for all of them.
3. **AWS Lambda**: the same container as a function, through AWS's Lambda Web Adapter, so Pexis needs no Lambda adapter of its own.

The accounts, sign-ins and anything billed are the owner's to set up. Everything below runs from the repository root unless it says otherwise, after `npm install` and `npm run build`.

## Try it locally first

```bash
cd examples/deploy-trial
node ../../packages/cli/dist/cli.js build
PORT=4101 SITE_ORIGIN=http://localhost:4101 NODE_ENV=production node .pexis/build/server.js
# in another terminal:
node scripts/smoke.mjs http://localhost:4101
```

With a database: add `DATABASE_URL=file:/tmp/trial.db` and run the smoke test with `--database`.

The container, as Cloud Run will run it:

```bash
docker build -f examples/deploy-trial/Dockerfile -t pexis-trial .
docker run --rm -p 8080:8080 -e SITE_ORIGIN=http://localhost:8080 pexis-trial
node scripts/smoke.mjs http://localhost:8080
```

Cloudflare's own runtime, on this computer, without an account (Wrangler is a dev dependency of this folder):

```bash
cd examples/deploy-trial
npm run dev:cloudflare        # or dev:cloudflare:d1, with a local D1
# in another terminal:
node scripts/smoke.mjs http://localhost:8787   # add --database with D1
```

Locally, the streaming check fails, and says why: Wrangler's simulator compresses HTML and holds a compressed stream back until it ends ([workers-sdk #7725](https://github.com/cloudflare/workers-sdk/issues/7725)). The real edge does not: deployed, the page streams (below).

## Trial 1: Cloudflare Workers

Needs a Cloudflare account with a verified email address; the free Workers plan is enough, D1 included. Wrangler, Cloudflare's command, runs through `npx` and signs in through the browser. The first deploy registers a `workers.dev` subdomain for the account if it has none.

1. Sign in and build:

   ```bash
   cd examples/deploy-trial
   npx wrangler login
   node ../../packages/cli/dist/cli.js build --target cloudflare --app app.cloudflare.ts
   ```

2. Deploy without a database, giving the address the first deploy prints as `SITE_ORIGIN`, so canonical links and the sitemap use it. A new subdomain's HTTPS certificate takes a few minutes; until then, connections fail.

   ```bash
   npx wrangler deploy --env ""
   npx wrangler deploy --env "" --var SITE_ORIGIN:https://pexis-trial.YOUR-SUBDOMAIN.workers.dev
   node ../../scripts/smoke.mjs https://pexis-trial.YOUR-SUBDOMAIN.workers.dev
   ```

3. With D1. The first deploy creates the database (no id to copy), and the table is created on the first request:

   ```bash
   npx wrangler deploy --env d1 --var SITE_ORIGIN:https://pexis-trial-d1.YOUR-SUBDOMAIN.workers.dev
   node ../../scripts/smoke.mjs https://pexis-trial-d1.YOUR-SUBDOMAIN.workers.dev --database
   ```

4. Clean up when done. `add_note` lets anyone write a note, so do not leave the D1 version running:

   ```bash
   npx wrangler delete --env "" && npx wrangler delete --env d1 && npx wrangler d1 delete pexis-trial
   ```

What this proves beyond the local run: `nodejs_compat` gives everything Pexis needs (AsyncLocalStorage, and the Node modules the bundle imports), static files are served as Workers assets, responses stream through Cloudflare's edge even compressed, and D1's batches carry the migrations.

**Result, 2 December 2026** (Wrangler 4.170): all 13 checks passed, without a database and with D1. Streamed pages sent their head about 40 ms after the request and the rest at 1.5 s, gzip-encoded as browsers ask.

## Trial 2: Google Cloud Run

Needs a Google Cloud project linked to a billing account; this trial fits in Cloud Run's free tier, which scales to zero when nobody visits. Linking a project needs the **Billing Account User** role (or administrator) on that billing account; seeing that other projects are billed is not enough. Install the `gcloud` command (`brew install --cask gcloud-cli` on a Mac), then, with your project id for `PROJECT`:

1. Sign in, choose the project and turn on what Cloud Run needs:

   ```bash
   gcloud auth login
   gcloud config set project PROJECT
   gcloud services enable run.googleapis.com artifactregistry.googleapis.com
   gcloud artifacts repositories create pexis --repository-format=docker --location=us-central1
   gcloud auth configure-docker us-central1-docker.pkg.dev
   ```

2. Build the image for Cloud Run's machines (`linux/amd64`, which a Mac with Apple silicon does not build by default) and push it:

   ```bash
   docker build --platform linux/amd64 -f examples/deploy-trial/Dockerfile -t us-central1-docker.pkg.dev/PROJECT/pexis/trial .
   docker push us-central1-docker.pkg.dev/PROJECT/pexis/trial
   ```

3. Deploy, then set `SITE_ORIGIN` to the address it prints:

   ```bash
   gcloud run deploy pexis-trial --image us-central1-docker.pkg.dev/PROJECT/pexis/trial --region us-central1 --allow-unauthenticated
   gcloud run services update pexis-trial --region us-central1 --update-env-vars SITE_ORIGIN=https://THE-ADDRESS.run.app
   ```

4. Check it:

   ```bash
   node scripts/smoke.mjs https://THE-ADDRESS.run.app
   ```

5. Clean up when done:

   ```bash
   gcloud run services delete pexis-trial --region us-central1
   gcloud artifacts repositories delete pexis --location=us-central1
   ```

What this proves beyond the local run: the container starts within Cloud Run's limits, `PORT` and `HOST` are honored, the visitor's address comes through Cloud Run's proxy (`PEXIS_TRUSTED_PROXIES=1`, set in the image), and responses stream through Google's front end.

**Result, 2 December 2026** (gcloud 594, Node 24 image): all 13 checks passed. Streamed pages sent their head about 50 ms after the request and the rest at 1.6 s through Google's front end, gzip-encoded as browsers ask.

A database on Cloud Run is a separate step, left for later: an instance's disk does not last, so it needs a hosted database reached by URL (Postgres or libSQL), and the image would need that database's client added.

## Trial 3: AWS Lambda

Needs an AWS account, the `aws` command signed in (`aws login`, or `aws sso login --profile NAME`), and Docker. The image is the Cloud Run one plus AWS's [Lambda Web Adapter](https://github.com/awslabs/aws-lambda-web-adapter), which passes each invocation to the Node server as an ordinary HTTP request and streams the response back. With your account id for `ACCOUNT` and `us-east-1` as the region:

1. Build the image and push it. Lambda refuses the attestations Docker Desktop adds, hence `--provenance=false --sbom=false`:

   ```bash
   aws ecr create-repository --repository-name pexis-trial
   aws ecr get-login-password | docker login --username AWS --password-stdin ACCOUNT.dkr.ecr.us-east-1.amazonaws.com
   docker build --platform linux/amd64 -f examples/deploy-trial/Dockerfile -t pexis-trial .
   docker buildx build --platform linux/amd64 --provenance=false --sbom=false -f examples/deploy-trial/Dockerfile.lambda -t ACCOUNT.dkr.ecr.us-east-1.amazonaws.com/pexis-trial:latest --push .
   ```

2. Create a role for the function and the function itself:

   ```bash
   aws iam create-role --role-name pexis-trial-lambda --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
   aws iam attach-role-policy --role-name pexis-trial-lambda --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
   aws lambda create-function --function-name pexis-trial --package-type Image --code ImageUri=ACCOUNT.dkr.ecr.us-east-1.amazonaws.com/pexis-trial:latest --role arn:aws:iam::ACCOUNT:role/pexis-trial-lambda --memory-size 512 --timeout 30
   ```

3. Give it a public address that streams, allow anyone to call it, and set `SITE_ORIGIN` to that address. `PEXIS_CLIENT_ADDRESS_FROM=lambda` lets the server see the visitor's address through the function URL, which passes on only the first, visitor-written `X-Forwarded-For` entry:

   ```bash
   aws lambda create-function-url-config --function-name pexis-trial --auth-type NONE --invoke-mode RESPONSE_STREAM
   aws lambda add-permission --function-name pexis-trial --statement-id public-url --action lambda:InvokeFunctionUrl --principal "*" --function-url-auth-type NONE
   aws lambda add-permission --function-name pexis-trial --statement-id public-url-invoke --action lambda:InvokeFunction --principal "*" --invoked-via-function-url
   aws lambda update-function-configuration --function-name pexis-trial --environment "Variables={SITE_ORIGIN=https://THE-ADDRESS.lambda-url.us-east-1.on.aws,PEXIS_TRUSTED_PROXIES=0,PEXIS_CLIENT_ADDRESS_FROM=lambda}"
   node scripts/smoke.mjs https://THE-ADDRESS.lambda-url.us-east-1.on.aws
   ```

4. Clean up when done:

   ```bash
   aws lambda delete-function --function-name pexis-trial
   aws logs delete-log-group --log-group-name /aws/lambda/pexis-trial
   aws iam detach-role-policy --role-name pexis-trial-lambda --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
   aws iam delete-role --role-name pexis-trial-lambda
   aws ecr delete-repository --repository-name pexis-trial --force
   ```

**Result, 2 December 2026** (Lambda Web Adapter 1.0.0, 512 MB, x86_64): all 13 checks passed. The first request after deploying (a cold start) took 1.5 s; streamed pages then sent their head about 80 ms after the request and the rest at 1.6 s.

## Recording the results

For each trial, keep the smoke test's output and note anything that needed a change. A failure is a finding: fix Pexis, not the check.
