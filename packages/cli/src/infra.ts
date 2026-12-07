// `pexis infra` writes what it takes to run the app on a host: a container
// image and the infrastructure around it, in the IaC tool the team already
// uses. Every template follows the same free practices: least-privilege
// roles, secrets kept out of files, encrypted disks, IMDSv2 only, image
// scanning, and nothing public but the app itself. The part Pexis owns sits
// between marker lines (managed.ts), so running it again updates only that.

import { begin, END, execLocal, type ManagedFile } from './managed.js';

/** Where the app can run. */
export const INFRA_TARGETS = {
  docker: { name: 'A container on any host that runs one (Fly, Render, Railway, App Runner, a server of your own)', tools: ['docker'] },
  cloudflare: { name: 'Cloudflare Workers', tools: ['wrangler'] },
  'aws-ec2': { name: 'AWS EC2: one server running the container', tools: ['terraform', 'cdk', 'pulumi', 'cloudformation'] },
  'aws-lambda': { name: 'AWS Lambda: the container through Lambda Web Adapter', tools: ['terraform', 'cdk', 'pulumi', 'cloudformation', 'sam'] },
  'cloud-run': { name: 'Google Cloud Run', tools: ['terraform', 'pulumi'] },
  'azure-container-apps': { name: 'Azure Container Apps', tools: ['bicep', 'terraform', 'pulumi'] },
} as const satisfies Record<string, { name: string; tools: readonly InfraTool[] }>;

/** The IaC tools, with what each needs installed. */
export const INFRA_TOOLS = {
  terraform: { name: 'Terraform or OpenTofu', install: 'the terraform or tofu command' },
  cdk: { name: 'AWS CDK (TypeScript)', install: 'nothing more: the CDK comes as dev dependencies' },
  pulumi: { name: 'Pulumi (TypeScript)', install: 'the pulumi command' },
  cloudformation: { name: 'AWS CloudFormation', install: 'the aws command' },
  sam: { name: 'AWS SAM', install: 'the sam command' },
  bicep: { name: 'Azure Bicep', install: 'the az command (it fetches Bicep itself)' },
  wrangler: { name: 'Wrangler', install: 'nothing more: Wrangler comes as a dev dependency' },
  docker: { name: 'Docker', install: 'Docker' },
} as const;

export type InfraTarget = keyof typeof INFRA_TARGETS;
export type InfraTool = 'terraform' | 'cdk' | 'pulumi' | 'cloudformation' | 'sam' | 'bicep' | 'wrangler' | 'docker';
type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/** What the templates need to know. */
export interface InfraProject {
  /** A name for the app's cloud resources: lowercase letters, digits and dashes. */
  name: string;
  /** The region resources go in. */
  region: string;
  /** Whether the app sends email through Amazon SES (PEX-130), so its role may. */
  ses: boolean;
  /**
   * Whether the app runs background jobs (@pexis/jobs), so a host without
   * timers between requests (Lambda, Workers) is woken every minute to run them.
   */
  jobs: boolean;
  /** The package manager, from the lockfile. */
  manager: Manager;
  /** The folder holding the lockfile, relative to the app: '.' for a standalone app, '../..' in a workspace. */
  context: string;
  /** The app's folder relative to that one: '.' for a standalone app. */
  app: string;
}

/** The default region for each cloud. */
export function defaultRegion(target: InfraTarget): string {
  return target === 'cloud-run' ? 'us-central1' : target === 'azure-container-apps' ? 'eastus' : 'us-east-1';
}

/** A resource name from the package name: lowercase, dashes, at most 32 characters. */
export function resourceName(packageName: string | undefined): string {
  const name = (packageName ?? '').replace(/^@[^/]+\//, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
  return /^[a-z]/.test(name) ? name : `app-${name || 'pexis'}`.slice(0, 32);
}

/** The npm packages a tool needs as dev dependencies of the app. */
export function devDependencies(target: InfraTarget, tool: InfraTool): string[] {
  if (tool === 'cdk') return ['aws-cdk', 'aws-cdk-lib', 'constructs'];
  if (tool === 'wrangler') return ['wrangler'];
  if (tool === 'pulumi') return ['@pulumi/pulumi', target === 'cloud-run' ? '@pulumi/gcp' : target === 'azure-container-apps' ? '@pulumi/azure-native' : '@pulumi/aws'];
  return [];
}

const HEADER = 'Written by `npx pexis infra`. The part between the pexis lines is replaced when it runs again; everything else is yours.';
const PORT = 8080;

/** Every file for a target and tool, relative to the app's folder. */
export function infraFiles(target: InfraTarget, tool: InfraTool, p: InfraProject): ManagedFile[] {
  if (target === 'cloudflare') return [{ path: 'wrangler.toml', content: wrangler(p) }];
  const files = [
    { path: 'Dockerfile', content: dockerfile(target, p) },
    { path: 'Dockerfile.dockerignore', content: dockerignore('Dockerfile.dockerignore') },
    // The legacy builder, docker-py (sam build) and Kaniko read only this one,
    // from the folder the image is built from.
    { path: p.context === '.' ? '.dockerignore' : `${p.context}/.dockerignore`, content: dockerignore('.dockerignore') },
  ];
  if (target === 'docker') return files;
  return [...files, ...iac(target, tool, p)];
}

function wrapped(comment: string, body: string[], before: string[] = []): string {
  return [`${comment} ${HEADER}`, ...before, `${comment} ${begin('infra')}`, ...body, `${comment} ${END}`, ''].join('\n');
}

// --- The container -----------------------------------------------------------

/**
 * How the image reads the visitor's address. X-Forwarded-For counts only
 * where a proxy that appends the real address always sits in front; anywhere
 * else the visitor writes it, and could choose their own address for rate limits.
 */
function clientAddress(target: InfraTarget): string[] {
  const base = `ENV NODE_ENV=production HOST=0.0.0.0 PORT=${PORT}`;
  switch (target) {
    case 'aws-lambda':
      return [base];
    case 'cloud-run':
      return ["# Cloud Run's front end appends the visitor's address to X-Forwarded-For.", `${base} PEXIS_TRUSTED_PROXIES=1`];
    case 'azure-container-apps':
      return ["# Container Apps' ingress appends the visitor's address to X-Forwarded-For.", `${base} PEXIS_TRUSTED_PROXIES=1`];
    case 'aws-ec2':
      return [
        '# Nothing sits in front of the server, so X-Forwarded-For is whatever the',
        '# visitor wrote and is never read. Behind a load balancer that appends the',
        "# visitor's address, set PEXIS_TRUSTED_PROXIES=1 in Parameter Store instead.",
        `${base} PEXIS_TRUSTED_PROXIES=0`,
      ];
    default:
      return [
        '# X-Forwarded-For is not read: with nothing in front, the visitor writes it.',
        "# Behind one proxy that appends the visitor's address (most hosts and load",
        '# balancers), run with -e PEXIS_TRUSTED_PROXIES=1.',
        `${base} PEXIS_TRUSTED_PROXIES=0`,
      ];
  }
}

function dockerfile(target: InfraTarget, p: InfraProject): string {
  const exec = execLocal(p.manager);
  const install = { npm: 'npm ci --no-audit --no-fund', pnpm: 'pnpm install --frozen-lockfile', yarn: 'yarn install --immutable', bun: 'bun install --frozen-lockfile' }[p.manager];
  // Leave only what the server needs at run time; yarn and bun have no
  // simple equivalent, so their images keep dev dependencies.
  const prune = { npm: ' && npm prune --omit=dev --no-audit --no-fund', pnpm: ' && pnpm prune --prod', yarn: '', bun: '' }[p.manager];
  const setup = p.manager === 'pnpm' || p.manager === 'yarn' ? 'corepack enable && ' : p.manager === 'bun' ? 'npm install --global bun && ' : '';
  const appDir = p.app === '.' ? '' : `${p.app}/`;
  const lambda = target === 'aws-lambda'
    ? [
        '# Lambda Web Adapter (github.com/awslabs/aws-lambda-web-adapter) turns Lambda',
        '# invocations into HTTP requests to the server and streams the response. It',
        '# does nothing outside Lambda, so the same image runs anywhere.',
        'COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:1.0.0 /lambda-adapter /opt/extensions/lambda-adapter',
        `ENV AWS_LWA_PORT=${PORT} AWS_LWA_READINESS_CHECK_PATH=/ AWS_LWA_INVOKE_MODE=response_stream`,
        '# A function URL passes on only the first X-Forwarded-For entry, which the',
        '# visitor writes, so the address comes from the adapter\'s request context.',
        'ENV PEXIS_CLIENT_ADDRESS_FROM=lambda',
      ]
    : [];
  const build = p.context === '.' ? 'docker build -t APP .' : `docker build -f ${p.app}/Dockerfile -t APP .  (from ${p.context === '..' ? 'the folder above' : 'the repository root'})`;
  // The built server reads server.js and public/ in .pexis/build, its
  // dependencies, and package.json for the module type; nothing else.
  const runtime = p.context === '.'
    ? ['package.json', 'node_modules', '.pexis/build'].map((path) => `COPY --from=build --chown=node:node /srv/${path} /srv/${path}`)
    : ['COPY --from=build --chown=node:node /runtime /srv'];
  // In a workspace, dependencies may link to the workspace's own packages, so
  // the folders those links point at come along too.
  const collect = p.context === '.'
    ? []
    : [
        '# Gather what the server reads at run time: the build, its dependencies and',
        '# the workspace packages they link to. If it needs another folder, add it here.',
        'RUN mkdir /runtime && cd /srv \\',
        ` && for path in package.json node_modules ${appDir}package.json ${appDir}node_modules ${appDir}.pexis/build \\`,
        `      $(find node_modules ${appDir}node_modules -maxdepth 2 -type l 2>/dev/null | xargs -r realpath --relative-to=/srv 2>/dev/null | grep -v -e '^\\.\\./' -e node_modules); do \\`,
        '      [ ! -e "$path" ] || cp -a --parents "$path" /runtime/; \\',
        '    done',
      ];
  return wrapped('#', [
    `# Build: ${build}`,
    `# Run:   docker run -p ${PORT}:${PORT} -e SITE_ORIGIN=http://localhost:${PORT} APP`,
    'FROM node:24-slim AS build',
    'WORKDIR /srv',
    'COPY . .',
    // .yarnrc.yml stays out of the build (it can hold a registry token), so
    // the one setting the server depends on from it is given here.
    ...(p.manager === 'yarn' ? ['# A node_modules folder, which plain node reads at run time.', 'ENV YARN_NODE_LINKER=node-modules'] : []),
    `RUN ${setup}${install} \\`,
    ` && ${appDir ? `cd ${p.app} && ` : ''}${exec} pexis build${appDir ? ' && cd /srv' : ''}${prune}`,
    ...collect,
    '',
    'FROM node:24-slim',
    'WORKDIR /srv',
    ...clientAddress(target),
    '# Only what the server reads at run time: no sources, settings or local files.',
    ...runtime,
    ...lambda,
    '# Not root: a flaw in the app cannot change the image.',
    'USER node',
    `EXPOSE ${PORT}`,
    `CMD ["node", "${appDir}.pexis/build/server.js"]`,
  ]);
}

// Kept out of the build context, so they are in no layer of either stage.
// The CDK reads neither ignore file, so it gets the same list as `exclude`.
const IGNORED = [
  '**/node_modules',
  '**/.pexis',
  '.git',
  '**/.env',
  '**/.env.*',
  '**/.dev.vars',
  '**/.dev.vars.*',
  '**/.npmrc',
  '**/.yarnrc.yml',
  '**/*.pem',
  '**/*.key',
  '**/*.tfvars',
  '**/*.tfvars.json',
  '**/*.tfstate*',
  '**/*.db',
  '**/*.db-*',
  '**/*.sqlite',
  '**/*.sqlite-*',
  '**/*.sqlite3',
  '**/*.sqlite3-*',
  '**/infra',
  '**/.terraform',
  '**/cdk.out',
];

function dockerignore(name: 'Dockerfile.dockerignore' | '.dockerignore'): string {
  return wrapped('#', [
    name === 'Dockerfile.dockerignore'
      ? '# BuildKit reads this one, named after the Dockerfile, even when a workspace builds from its root.'
      : '# For builders that read only .dockerignore (the legacy builder, sam build, Kaniko): the same list as Dockerfile.dockerignore.',
    '# Never in the image: dependencies are installed fresh, and secrets and local data stay out.',
    "# A private registry's token in .npmrc or .yarnrc.yml goes in as a build secret, not a file.",
    ...IGNORED,
  ]);
}

// --- Cloudflare ----------------------------------------------------------------

function wrangler(p: InfraProject): string {
  return wrapped('#', [
    '# Build, then deploy: npx pexis build --target cloudflare && npx wrangler deploy',
    `name = "${p.name}"`,
    'main = ".pexis/cloudflare/worker.js"',
    `compatibility_date = "${new Date().toISOString().slice(0, 10)}"`,
    'compatibility_flags = ["nodejs_compat"]',
    'assets = { directory = ".pexis/cloudflare/public" }',
    'workers_dev = true',
    '# No public address for every version: only what is deployed is reachable.',
    'preview_urls = false',
    ...(p.jobs ? ['# Runs due background jobs every minute (@pexis/jobs).', 'triggers = { crons = ["* * * * *"] }'] : []),
    '',
    '[vars]',
    '# The first deploy prints the address; put it here (or your own domain) and deploy again.',
    `SITE_ORIGIN = "https://${p.name}.YOUR-SUBDOMAIN.workers.dev"`,
    '# Secrets never go here: npx wrangler secret put NAME',
  ]);
}

// --- IaC ---------------------------------------------------------------------

function iac(target: InfraTarget, tool: InfraTool, p: InfraProject): ManagedFile[] {
  const key = `${target}:${tool}`;
  switch (key) {
    case 'aws-ec2:terraform': return [{ path: 'infra/main.tf', content: ec2Terraform(p) }];
    case 'aws-ec2:cdk': return cdk(p, ec2Cdk(p));
    case 'aws-ec2:pulumi': return pulumi(p, ec2Pulumi(p));
    case 'aws-ec2:cloudformation': return [{ path: 'infra/template.yaml', content: ec2CloudFormation(p) }];
    case 'aws-lambda:terraform': return [{ path: 'infra/main.tf', content: lambdaTerraform(p) }];
    case 'aws-lambda:cdk': return cdk(p, lambdaCdk(p));
    case 'aws-lambda:pulumi': return pulumi(p, lambdaPulumi(p));
    case 'aws-lambda:cloudformation': return [{ path: 'infra/template.yaml', content: lambdaCloudFormation(p) }];
    case 'aws-lambda:sam': return [{ path: 'infra/template.yaml', content: lambdaSam(p) }];
    case 'cloud-run:terraform': return [{ path: 'infra/main.tf', content: cloudRunTerraform(p) }];
    case 'cloud-run:pulumi': return pulumi(p, cloudRunPulumi(p));
    case 'azure-container-apps:bicep': return [{ path: 'infra/main.bicep', content: azureBicep(p) }];
    case 'azure-container-apps:terraform': return [{ path: 'infra/main.tf', content: azureTerraform(p) }];
    case 'azure-container-apps:pulumi': return pulumi(p, azurePulumi(p));
    default: throw new Error(`${INFRA_TOOLS[tool].name} is not offered for ${INFRA_TARGETS[target].name}.`);
  }
}

/**
 * The script an EC2 server runs at first boot: install Docker, read the
 * app's settings and secrets from Parameter Store under /NAME/, pull the
 * image and keep it running. Placeholders are filled in by each tool's own
 * syntax; the script itself uses only $NAME-style shell variables, which
 * none of those syntaxes touch.
 */
function userData(v: { image: string; region: string; name: string; origin: string }): string[] {
  return [
    '#!/bin/bash',
    'set -euo pipefail',
    'dnf install -y docker',
    'systemctl enable --now docker',
    `cat > /usr/local/bin/app-start <<'SCRIPT'`,
    '#!/bin/bash',
    'set -euo pipefail',
    `IMAGE='${v.image}'`,
    `REGION='${v.region}'`,
    '# Settings and secrets live in Parameter Store under /NAME/, never in this file.',
    `aws ssm get-parameters-by-path --region "$REGION" --path '/${v.name}/' --recursive --with-decryption --query 'Parameters[].[Name,Value]' --output text \\`,
    `  | while IFS=$'\\t' read -r key value; do printf '%s=%s\\n' "$(basename "$key")" "$value"; done > /etc/app.env`,
    'chmod 600 /etc/app.env',
    '# The public address: SITE_ORIGIN in Parameter Store (an https:// one, once TLS',
    "# is in front), or else this server's own.",
    `grep -q '^SITE_ORIGIN=' /etc/app.env || echo 'SITE_ORIGIN=${v.origin}' >> /etc/app.env`,
    `aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$(echo "$IMAGE" | cut -d/ -f1)"`,
    'docker pull "$IMAGE"',
    'docker rm -f app 2>/dev/null || true',
    '# One long-lived server, so sessions and rate limits may stay in its memory.',
    `exec docker run --name app --rm -p 80:${PORT} --env-file /etc/app.env -e PEXIS_SINGLE_INSTANCE=1 "$IMAGE"`,
    'SCRIPT',
    'chmod 755 /usr/local/bin/app-start',
    `cat > /etc/systemd/system/app.service <<'UNIT'`,
    '[Unit]',
    'After=docker.service network-online.target',
    'Requires=docker.service',
    '[Service]',
    'ExecStart=/usr/local/bin/app-start',
    'Restart=always',
    'RestartSec=5',
    '[Install]',
    'WantedBy=multi-user.target',
    'UNIT',
    'systemctl daemon-reload',
    'systemctl enable --now app',
  ];
}

// The container reaches the instance role only through instance metadata, and
// only when the hop limit allows one more hop than the host. It needs the role
// for SES alone: the host, not the container, reads Parameter Store and pulls
// the image.
const hopLimit = (p: InfraProject) => (p.ses ? 2 : 1);
const hopNote = (p: InfraProject) =>
  p.ses ? 'IMDSv2 only; a hop limit of 2 lets the container reach it, for the role\'s SES permission.' : 'IMDSv2 only; a hop limit of 1 keeps the role out of the container\'s reach.';

/** Why an EC2 server must not take real traffic as it is, and what fixes it. */
const EC2_PLAIN_HTTP = [
  'Plain HTTP only: the admin password and session cookies cross the network',
  'unencrypted. Before real traffic or any sign-in, put TLS in front, with a',
  'load balancer and an ACM certificate or with CloudFront; then put SITE_ORIGIN',
  '(the https:// address) and PEXIS_TRUSTED_PROXIES=1 in Parameter Store.',
];

// Escapes text for a JavaScript template literal, leaving ${…} placeholders alone.
const jsTemplate = (lines: string[]) => lines.join('\n').replace(/\\/g, '\\\\').replace(/`/g, '\\`');

const AL2023_ARM = '/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64';
// A scheduled event runs due jobs within the function's own time limit, so
// with jobs it stays above one job's default limit (60 seconds).
const lambdaTimeout = (p: InfraProject) => (p.jobs ? 90 : 30);
const JOBS_NOTE = 'Runs due background jobs every minute: Lambda Web Adapter passes the event to the app at /events. Keep the timeout above the longest job.';

const LWA_NOTE = 'Lambda needs both permissions on a public function URL: one for the URL, one for invoking through it.';

function ec2Terraform(p: InfraProject): string {
  return wrapped('#', [
    'terraform {',
    '  required_version = ">= 1.6"',
    '  required_providers {',
    '    aws = {',
    '      source  = "hashicorp/aws"',
    '      version = "~> 6.0"',
    '    }',
    '  }',
    '}',
    '',
    'provider "aws" {',
    '  region = var.region',
    '}',
    '',
    'variable "region" {',
    '  type    = string',
    `  default = "${p.region}"`,
    '}',
    '',
    'variable "name" {',
    '  type    = string',
    `  default = "${p.name}"`,
    '}',
    '',
    'variable "image" {',
    '  description = "The image to run, as pushed to the registry. Empty on the first apply, which creates the registry only."',
    '  type        = string',
    '  default     = ""',
    '}',
    '',
    'variable "instance_type" {',
    '  description = "An Arm (Graviton) type: the image is built for linux/arm64."',
    '  type        = string',
    '  default     = "t4g.small"',
    '}',
    '',
    'data "aws_caller_identity" "current" {}',
    'data "aws_partition" "current" {}',
    '',
    'data "aws_ssm_parameter" "ami" {',
    `  name = "${AL2023_ARM}"`,
    '}',
    '',
    'data "aws_vpc" "default" {',
    '  default = true',
    '}',
    '',
    'resource "aws_ecr_repository" "app" {',
    '  name = var.name',
    '  image_scanning_configuration {',
    '    scan_on_push = true',
    '  }',
    '}',
    '',
    '# Old images cost money and are never run again: keep the last ten.',
    'resource "aws_ecr_lifecycle_policy" "app" {',
    '  repository = aws_ecr_repository.app.name',
    '  policy = jsonencode({',
    '    rules = [{',
    '      rulePriority = 1',
    '      description  = "Keep the last ten images"',
    '      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 10 }',
    '      action       = { type = "expire" }',
    '    }]',
    '  })',
    '}',
    '',
    ...EC2_PLAIN_HTTP.map((l) => `# ${l}`),
    '',
    '# Only the app is public. No SSH port: reach the server with Session Manager.',
    'resource "aws_security_group" "app" {',
    '  name_prefix = "${var.name}-"',
    '  vpc_id      = data.aws_vpc.default.id',
    '  ingress {',
    '    description      = "HTTP"',
    '    from_port        = 80',
    '    to_port          = 80',
    '    protocol         = "tcp"',
    '    cidr_blocks      = ["0.0.0.0/0"]',
    '    ipv6_cidr_blocks = ["::/0"]',
    '  }',
    '  egress {',
    '    from_port        = 0',
    '    to_port          = 0',
    '    protocol         = "-1"',
    '    cidr_blocks      = ["0.0.0.0/0"]',
    '    ipv6_cidr_blocks = ["::/0"]',
    '  }',
    '}',
    '',
    'resource "aws_iam_role" "server" {',
    '  name_prefix = "${var.name}-"',
    '  assume_role_policy = jsonencode({',
    '    Version   = "2012-10-17"',
    '    Statement = [{ Effect = "Allow", Principal = { Service = "ec2.amazonaws.com" }, Action = "sts:AssumeRole" }]',
    '  })',
    '}',
    '',
    'resource "aws_iam_role_policy_attachment" "session_manager" {',
    '  role       = aws_iam_role.server.name',
    '  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/AmazonSSMManagedInstanceCore"',
    '}',
    '',
    '# Exactly what the server does: pull its image, read its own settings' + (p.ses ? ', send email.' : '.'),
    'resource "aws_iam_role_policy" "server" {',
    '  role = aws_iam_role.server.id',
    '  policy = jsonencode({',
    '    Version = "2012-10-17"',
    '    Statement = [',
    '      { Effect = "Allow", Action = "ecr:GetAuthorizationToken", Resource = "*" },',
    '      { Effect = "Allow", Action = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability"], Resource = aws_ecr_repository.app.arn },',
    '      { Effect = "Allow", Action = "ssm:GetParametersByPath", Resource = ["arn:${data.aws_partition.current.partition}:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:parameter/${var.name}", "arn:${data.aws_partition.current.partition}:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:parameter/${var.name}/*"] },',
    '      { Effect = "Allow", Action = "kms:Decrypt", Resource = "*", Condition = { StringEquals = { "kms:ViaService" = "ssm.${var.region}.amazonaws.com" } } },',
    ...(p.ses ? ['      { Effect = "Allow", Action = ["ses:SendEmail", "ses:SendRawEmail"], Resource = "*" },'] : []),
    '    ]',
    '  })',
    '}',
    '',
    'resource "aws_iam_instance_profile" "server" {',
    '  name_prefix = "${var.name}-"',
    '  role        = aws_iam_role.server.name',
    '}',
    '',
    '# A fixed address, so SITE_ORIGIN is known before the server starts.',
    'resource "aws_eip" "app" {',
    '  domain = "vpc"',
    '}',
    '',
    'resource "aws_instance" "app" {',
    '  count                  = var.image == "" ? 0 : 1',
    '  ami                    = data.aws_ssm_parameter.ami.insecure_value',
    '  instance_type          = var.instance_type',
    '  iam_instance_profile   = aws_iam_instance_profile.server.name',
    '  vpc_security_group_ids = [aws_security_group.app.id]',
    `  # ${hopNote(p)}`,
    '  metadata_options {',
    '    http_endpoint               = "enabled"',
    '    http_tokens                 = "required"',
    `    http_put_response_hop_limit = ${hopLimit(p)}`,
    '  }',
    '  root_block_device {',
    '    encrypted   = true',
    '    volume_type = "gp3"',
    '    volume_size = 16',
    '  }',
    '  # A new image means a new server, started from scratch.',
    '  user_data_replace_on_change = true',
    '  user_data                   = <<-EOT',
    ...userData({ image: '${var.image}', region: '${var.region}', name: '${var.name}', origin: 'http://${aws_eip.app.public_ip}' }).map((l) => `    ${l}`),
    '  EOT',
    '  tags = {',
    '    Name = var.name',
    '  }',
    '}',
    '',
    'resource "aws_eip_association" "app" {',
    '  count         = length(aws_instance.app)',
    '  instance_id   = aws_instance.app[0].id',
    '  allocation_id = aws_eip.app.id',
    '}',
    '',
    'output "registry" {',
    '  value = aws_ecr_repository.app.repository_url',
    '}',
    '',
    'output "url" {',
    '  description = "Plain HTTP: put TLS in front before real traffic (see the note above the security group)."',
    '  value       = "http://${aws_eip.app.public_ip}"',
    '}',
  ]);
}

function lambdaTerraform(p: InfraProject): string {
  return wrapped('#', [
    'terraform {',
    '  required_version = ">= 1.6"',
    '  required_providers {',
    '    aws = {',
    '      source  = "hashicorp/aws"',
    '      version = "~> 6.0"',
    '    }',
    '  }',
    '}',
    '',
    'provider "aws" {',
    '  region = var.region',
    '}',
    '',
    'variable "region" {',
    '  type    = string',
    `  default = "${p.region}"`,
    '}',
    '',
    'variable "name" {',
    '  type    = string',
    `  default = "${p.name}"`,
    '}',
    '',
    'variable "image" {',
    '  description = "The image to run, as pushed to the registry. Empty on the first apply, which creates the registry only."',
    '  type        = string',
    '  default     = ""',
    '}',
    '',
    'variable "site_origin" {',
    '  description = "The public address: the url output after the first apply with an image, or your own domain."',
    '  type        = string',
    '  default     = ""',
    '}',
    '',
    'variable "environment" {',
    '  description = "Settings for the app. Secrets belong in a secret store, not here."',
    '  type        = map(string)',
    '  default     = {}',
    '}',
    '',
    '# Behind CloudFront, the function URL is CloudFront\'s origin: CloudFront proves',
    '# each request came through it with a secret header (pass it as',
    '# TF_VAR_origin_secret, never in a file), and the visitor\'s address comes from',
    '# its CloudFront-Viewer-Address header.',
    'variable "behind_cloudfront" {',
    '  description = "True when a CloudFront distribution sends requests to the function URL."',
    '  type        = bool',
    '  default     = false',
    '}',
    '',
    'variable "origin_secret" {',
    '  description = "The value CloudFront sends in the x-pexis-origin-secret header: a long random string."',
    '  type        = string',
    '  default     = ""',
    '  sensitive   = true',
    '}',
    '',
    'data "aws_partition" "current" {}',
    '',
    'resource "aws_ecr_repository" "app" {',
    '  name = var.name',
    '  image_scanning_configuration {',
    '    scan_on_push = true',
    '  }',
    '}',
    '',
    'resource "aws_iam_role" "function" {',
    '  name_prefix = "${var.name}-"',
    '  assume_role_policy = jsonencode({',
    '    Version   = "2012-10-17"',
    '    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]',
    '  })',
    '}',
    '',
    'resource "aws_iam_role_policy_attachment" "logs" {',
    '  role       = aws_iam_role.function.name',
    '  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"',
    '}',
    ...(p.ses
      ? [
          '',
          'resource "aws_iam_role_policy" "email" {',
          '  role = aws_iam_role.function.id',
          '  policy = jsonencode({',
          '    Version   = "2012-10-17"',
          '    Statement = [{ Effect = "Allow", Action = ["ses:SendEmail", "ses:SendRawEmail"], Resource = "*" }]',
          '  })',
          '}',
        ]
      : []),
    '',
    '# Logs kept for a month, not forever.',
    'resource "aws_cloudwatch_log_group" "function" {',
    '  name              = "/aws/lambda/${var.name}"',
    '  retention_in_days = 30',
    '}',
    '',
    'resource "aws_lambda_function" "app" {',
    '  count         = var.image == "" ? 0 : 1',
    '  function_name = var.name',
    '  package_type  = "Image"',
    '  image_uri     = var.image',
    '  architectures = ["x86_64"]',
    '  role          = aws_iam_role.function.arn',
    '  memory_size   = 512',
    `  timeout       = ${lambdaTimeout(p)}`,
    '  environment {',
    '    variables = merge(',
    '      var.environment,',
    '      # The function URL\'s own host name is answered as the public site.',
    '      { PEXIS_CLIENT_ADDRESS_FROM = var.behind_cloudfront ? "cloudfront" : "lambda", PEXIS_ORIGIN_HOSTS = "*.on.aws" },',
    '      var.site_origin == "" ? {} : { SITE_ORIGIN = var.site_origin },',
    '      var.origin_secret == "" ? {} : { PEXIS_ORIGIN_SECRET = var.origin_secret },',
    '    )',
    '  }',
    '  depends_on = [aws_cloudwatch_log_group.function, aws_iam_role_policy_attachment.logs]',
    '  lifecycle {',
    '    precondition {',
    '      condition     = !var.behind_cloudfront || length(var.origin_secret) >= 16',
    '      error_message = "behind_cloudfront needs origin_secret (TF_VAR_origin_secret), at least 16 characters, or anyone could reach the function directly and choose their address."',
    '    }',
    '  }',
    '}',
    '',
    '# A public address that streams responses.',
    'resource "aws_lambda_function_url" "app" {',
    '  count              = length(aws_lambda_function.app)',
    '  function_name      = aws_lambda_function.app[0].function_name',
    '  authorization_type = "NONE"',
    '  invoke_mode        = "RESPONSE_STREAM"',
    '}',
    '',
    `# ${LWA_NOTE}`,
    'resource "aws_lambda_permission" "url" {',
    '  count                  = length(aws_lambda_function.app)',
    '  statement_id           = "public-url"',
    '  action                 = "lambda:InvokeFunctionUrl"',
    '  function_name          = aws_lambda_function.app[0].function_name',
    '  principal              = "*"',
    '  function_url_auth_type = "NONE"',
    '}',
    '',
    'resource "aws_lambda_permission" "invoke" {',
    '  count                    = length(aws_lambda_function.app)',
    '  statement_id             = "public-url-invoke"',
    '  action                   = "lambda:InvokeFunction"',
    '  function_name            = aws_lambda_function.app[0].function_name',
    '  principal                = "*"',
    '  invoked_via_function_url = true',
    '}',
    ...(p.jobs
      ? [
          '',
          `# ${JOBS_NOTE}`,
          'resource "aws_cloudwatch_event_rule" "jobs" {',
          '  count               = length(aws_lambda_function.app)',
          '  name                = "${var.name}-jobs"',
          '  schedule_expression = "rate(1 minute)"',
          '}',
          '',
          'resource "aws_cloudwatch_event_target" "jobs" {',
          '  count = length(aws_lambda_function.app)',
          '  rule  = aws_cloudwatch_event_rule.jobs[0].name',
          '  arn   = aws_lambda_function.app[0].arn',
          '}',
          '',
          '# Only this schedule may invoke the function this way.',
          'resource "aws_lambda_permission" "jobs" {',
          '  count         = length(aws_lambda_function.app)',
          '  statement_id  = "background-jobs"',
          '  action        = "lambda:InvokeFunction"',
          '  function_name = aws_lambda_function.app[0].function_name',
          '  principal     = "events.amazonaws.com"',
          '  source_arn    = aws_cloudwatch_event_rule.jobs[0].arn',
          '}',
        ]
      : []),
    '',
    'output "registry" {',
    '  value = aws_ecr_repository.app.repository_url',
    '}',
    '',
    'output "url" {',
    '  value = length(aws_lambda_function_url.app) > 0 ? aws_lambda_function_url.app[0].function_url : ""',
    '}',
    '',
    '# The domain name for a CloudFront origin.',
    'output "origin_domain" {',
    '  value = length(aws_lambda_function_url.app) > 0 ? split("/", aws_lambda_function_url.app[0].function_url)[2] : ""',
    '}',
  ]);
}

function cloudRunTerraform(p: InfraProject): string {
  return wrapped('#', [
    'terraform {',
    '  required_version = ">= 1.6"',
    '  required_providers {',
    '    google = {',
    '      source  = "hashicorp/google"',
    '      version = "~> 7.0"',
    '    }',
    '  }',
    '}',
    '',
    'provider "google" {',
    '  project = var.project',
    '  region  = var.region',
    '}',
    '',
    'variable "project" {',
    '  description = "The Google Cloud project id."',
    '  type        = string',
    '}',
    '',
    'variable "region" {',
    '  type    = string',
    `  default = "${p.region}"`,
    '}',
    '',
    'variable "name" {',
    '  type    = string',
    `  default = "${p.name}"`,
    '}',
    '',
    'variable "image" {',
    '  description = "The image to run, as pushed to the registry. Empty on the first apply, which creates the registry only."',
    '  type        = string',
    '  default     = ""',
    '}',
    '',
    'variable "environment" {',
    '  description = "Settings for the app. Secrets belong in Secret Manager, not here."',
    '  type        = map(string)',
    '  default     = {}',
    '}',
    '',
    'resource "google_project_service" "services" {',
    '  for_each           = toset(["run.googleapis.com", "artifactregistry.googleapis.com"])',
    '  service            = each.value',
    '  disable_on_destroy = false',
    '}',
    '',
    'data "google_project" "this" {}',
    '',
    'resource "google_artifact_registry_repository" "app" {',
    '  repository_id = var.name',
    '  location      = var.region',
    '  format        = "DOCKER"',
    '  depends_on    = [google_project_service.services]',
    '}',
    '',
    '# Its own identity with no roles, instead of the default one, which can edit the whole project.',
    'resource "google_service_account" "app" {',
    '  account_id   = substr(var.name, 0, 30)',
    '  display_name = "${var.name} (Cloud Run)"',
    '}',
    '',
    'locals {',
    '  # Cloud Run\'s address is known before the service exists, so SITE_ORIGIN can be set at once.',
    '  origin = "https://${var.name}-${data.google_project.this.number}.${var.region}.run.app"',
    '}',
    '',
    'resource "google_cloud_run_v2_service" "app" {',
    '  count    = var.image == "" ? 0 : 1',
    '  name     = var.name',
    '  location = var.region',
    '  ingress  = "INGRESS_TRAFFIC_ALL"',
    '  template {',
    '    service_account = google_service_account.app.email',
    '    scaling {',
    '      max_instance_count = 10',
    '    }',
    '    containers {',
    '      image = var.image',
    '      ports {',
    `        container_port = ${PORT}`,
    '      }',
    '      env {',
    '        name  = "SITE_ORIGIN"',
    '        value = local.origin',
    '      }',
    '      dynamic "env" {',
    '        for_each = var.environment',
    '        content {',
    '          name  = env.key',
    '          value = env.value',
    '        }',
    '      }',
    '    }',
    '  }',
    '  depends_on = [google_project_service.services]',
    '}',
    '',
    'resource "google_cloud_run_v2_service_iam_member" "public" {',
    '  count    = length(google_cloud_run_v2_service.app)',
    '  name     = google_cloud_run_v2_service.app[0].name',
    '  location = var.region',
    '  role     = "roles/run.invoker"',
    '  member   = "allUsers"',
    '}',
    '',
    'output "registry" {',
    '  value = "${var.region}-docker.pkg.dev/${var.project}/${google_artifact_registry_repository.app.repository_id}"',
    '}',
    '',
    'output "url" {',
    '  value = local.origin',
    '}',
  ]);
}

function azureTerraform(p: InfraProject): string {
  return wrapped('#', [
    'terraform {',
    '  required_version = ">= 1.6"',
    '  required_providers {',
    '    azurerm = {',
    '      source  = "hashicorp/azurerm"',
    '      version = "~> 4.0"',
    '    }',
    '    random = {',
    '      source  = "hashicorp/random"',
    '      version = "~> 3.0"',
    '    }',
    '  }',
    '}',
    '',
    'provider "azurerm" {',
    '  features {}',
    '}',
    '',
    'variable "location" {',
    '  type    = string',
    `  default = "${p.region}"`,
    '}',
    '',
    'variable "name" {',
    '  type    = string',
    `  default = "${p.name}"`,
    '}',
    '',
    'variable "image" {',
    '  description = "The image to run, as pushed to the registry. Empty on the first apply, which creates the registry only."',
    '  type        = string',
    '  default     = ""',
    '}',
    '',
    'variable "environment" {',
    '  description = "Settings for the app. Secrets belong in the app\'s secrets, not here."',
    '  type        = map(string)',
    '  default     = {}',
    '}',
    '',
    'resource "azurerm_resource_group" "app" {',
    '  name     = var.name',
    '  location = var.location',
    '}',
    '',
    'resource "random_string" "registry" {',
    '  length  = 8',
    '  upper   = false',
    '  special = false',
    '}',
    '',
    '# No admin password: the app pulls with its own identity.',
    'resource "azurerm_container_registry" "app" {',
    '  name                = substr("${replace(var.name, "-", "")}${random_string.registry.result}", 0, 50)',
    '  resource_group_name = azurerm_resource_group.app.name',
    '  location            = var.location',
    '  sku                 = "Basic"',
    '  admin_enabled       = false',
    '}',
    '',
    'resource "azurerm_log_analytics_workspace" "app" {',
    '  name                = "${var.name}-logs"',
    '  resource_group_name = azurerm_resource_group.app.name',
    '  location            = var.location',
    '  retention_in_days   = 30',
    '}',
    '',
    'resource "azurerm_container_app_environment" "app" {',
    '  name                       = "${var.name}-env"',
    '  resource_group_name        = azurerm_resource_group.app.name',
    '  location                   = var.location',
    '  log_analytics_workspace_id = azurerm_log_analytics_workspace.app.id',
    '}',
    '',
    'resource "azurerm_user_assigned_identity" "app" {',
    '  name                = "${var.name}-identity"',
    '  resource_group_name = azurerm_resource_group.app.name',
    '  location            = var.location',
    '}',
    '',
    'resource "azurerm_role_assignment" "pull" {',
    '  scope                = azurerm_container_registry.app.id',
    '  role_definition_name = "AcrPull"',
    '  principal_id         = azurerm_user_assigned_identity.app.principal_id',
    '}',
    '',
    'locals {',
    '  origin = "https://${var.name}.${azurerm_container_app_environment.app.default_domain}"',
    '}',
    '',
    'resource "azurerm_container_app" "app" {',
    '  count                        = var.image == "" ? 0 : 1',
    '  name                         = var.name',
    '  resource_group_name          = azurerm_resource_group.app.name',
    '  container_app_environment_id = azurerm_container_app_environment.app.id',
    '  revision_mode                = "Single"',
    '  identity {',
    '    type         = "UserAssigned"',
    '    identity_ids = [azurerm_user_assigned_identity.app.id]',
    '  }',
    '  registry {',
    '    server   = azurerm_container_registry.app.login_server',
    '    identity = azurerm_user_assigned_identity.app.id',
    '  }',
    '  ingress {',
    '    external_enabled = true',
    `    target_port      = ${PORT}`,
    '    traffic_weight {',
    '      latest_revision = true',
    '      percentage      = 100',
    '    }',
    '  }',
    '  template {',
    '    min_replicas = 0',
    '    max_replicas = 10',
    '    container {',
    '      name   = "app"',
    '      image  = var.image',
    '      cpu    = 0.5',
    '      memory = "1Gi"',
    '      env {',
    '        name  = "SITE_ORIGIN"',
    '        value = local.origin',
    '      }',
    '      dynamic "env" {',
    '        for_each = var.environment',
    '        content {',
    '          name  = env.key',
    '          value = env.value',
    '        }',
    '      }',
    '    }',
    '  }',
    '  depends_on = [azurerm_role_assignment.pull]',
    '}',
    '',
    'output "registry" {',
    '  value = azurerm_container_registry.app.login_server',
    '}',
    '',
    'output "url" {',
    '  value = local.origin',
    '}',
  ]);
}

function azureBicep(p: InfraProject): string {
  return wrapped('//', [
    `param name string = '${p.name}'`,
    'param location string = resourceGroup().location',
    "@description('The image to run, as pushed to the registry. Empty on the first deployment, which creates the registry only.')",
    "param image string = ''",
    "@description('Settings for the app, as name and value pairs. Secrets belong in the app secrets, not here.')",
    'param settings array = []',
    '',
    '// No admin password: the app pulls with its own identity.',
    "resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {",
    "  name: take('${replace(name, '-', '')}${uniqueString(resourceGroup().id)}', 50)",
    '  location: location',
    "  sku: { name: 'Basic' }",
    '  properties: { adminUserEnabled: false }',
    '}',
    '',
    "resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {",
    "  name: '${name}-logs'",
    '  location: location',
    "  properties: { sku: { name: 'PerGB2018' }, retentionInDays: 30 }",
    '}',
    '',
    "resource appEnvironment 'Microsoft.App/managedEnvironments@2024-03-01' = {",
    "  name: '${name}-env'",
    '  location: location',
    '  properties: {',
    '    appLogsConfiguration: {',
    "      destination: 'log-analytics'",
    '      logAnalyticsConfiguration: {',
    '        customerId: logs.properties.customerId',
    '        sharedKey: logs.listKeys().primarySharedKey',
    '      }',
    '    }',
    '  }',
    '}',
    '',
    "resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {",
    "  name: '${name}-identity'",
    '  location: location',
    '}',
    '',
    '// AcrPull: the identity may pull images and nothing else.',
    "resource pull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {",
    "  name: guid(registry.id, identity.id, 'AcrPull')",
    '  scope: registry',
    '  properties: {',
    "    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')",
    '    principalId: identity.properties.principalId',
    "    principalType: 'ServicePrincipal'",
    '  }',
    '}',
    '',
    "var origin = 'https://${name}.${appEnvironment.properties.defaultDomain}'",
    '',
    "resource app 'Microsoft.App/containerApps@2024-03-01' = if (!empty(image)) {",
    '  name: name',
    '  location: location',
    "  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }",
    '  properties: {',
    '    managedEnvironmentId: appEnvironment.id',
    '    configuration: {',
    `      ingress: { external: true, targetPort: ${PORT}, allowInsecure: false }`,
    '      registries: [{ server: registry.properties.loginServer, identity: identity.id }]',
    '    }',
    '    template: {',
    '      containers: [{',
    "        name: 'app'",
    '        image: image',
    "        resources: { cpu: json('0.5'), memory: '1Gi' }",
    "        env: concat([{ name: 'SITE_ORIGIN', value: origin }], settings)",
    '      }]',
    '      scale: { minReplicas: 0, maxReplicas: 10 }',
    '    }',
    '  }',
    '  dependsOn: [pull]',
    '}',
    '',
    'output registry string = registry.properties.loginServer',
    'output url string = origin',
  ]);
}

// --- CloudFormation and SAM (long-form intrinsics, so the YAML is plain) -----

function ec2CloudFormation(p: InfraProject): string {
  const script = userData({ image: '${Image}', region: '${AWS::Region}', name: '${Name}', origin: 'http://${Address}' });
  return wrapped('#', [
    "AWSTemplateFormatVersion: '2010-09-09'",
    `Description: ${p.name} on one EC2 server running its container`,
    'Parameters:',
    '  Name:',
    '    Type: String',
    `    Default: ${p.name}`,
    '  Image:',
    '    Type: String',
    "    Default: ''",
    '    Description: The image to run, as pushed to the registry. Empty on the first deployment, which creates the registry only.',
    '  InstanceType:',
    '    Type: String',
    '    Default: t4g.small',
    '    Description: An Arm (Graviton) type, since the image is built for linux/arm64.',
    '  AmiId:',
    "    Type: 'AWS::SSM::Parameter::Value<AWS::EC2::Image::Id>'",
    `    Default: ${AL2023_ARM}`,
    'Conditions:',
    '  HasImage:',
    '    Fn::Not:',
    '      - Fn::Equals: [{ Ref: Image }, \'\']',
    'Resources:',
    '  Repository:',
    "    Type: 'AWS::ECR::Repository'",
    '    Properties:',
    '      RepositoryName: { Ref: Name }',
    '      ImageScanningConfiguration: { ScanOnPush: true }',
    '      LifecyclePolicy:',
    '        LifecyclePolicyText: \'{"rules":[{"rulePriority":1,"description":"Keep the last ten images","selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":10},"action":{"type":"expire"}}]}\'',
    ...EC2_PLAIN_HTTP.map((l) => `  # ${l}`),
    '  # Only the app is public. No SSH port: reach the server with Session Manager.',
    '  SecurityGroup:',
    "    Type: 'AWS::EC2::SecurityGroup'",
    '    Properties:',
    '      GroupDescription: HTTP to the app',
    '      SecurityGroupIngress:',
    '        - { IpProtocol: tcp, FromPort: 80, ToPort: 80, CidrIp: 0.0.0.0/0 }',
    "        - { IpProtocol: tcp, FromPort: 80, ToPort: 80, CidrIpv6: '::/0' }",
    '  Role:',
    "    Type: 'AWS::IAM::Role'",
    '    Properties:',
    '      AssumeRolePolicyDocument:',
    "        Version: '2012-10-17'",
    '        Statement:',
    "          - { Effect: Allow, Principal: { Service: ec2.amazonaws.com }, Action: 'sts:AssumeRole' }",
    '      ManagedPolicyArns:',
    "        - Fn::Sub: 'arn:${AWS::Partition}:iam::aws:policy/AmazonSSMManagedInstanceCore'",
    '      Policies:',
    '        - PolicyName: server',
    '          PolicyDocument:',
    "            Version: '2012-10-17'",
    '            Statement:',
    "              - { Effect: Allow, Action: 'ecr:GetAuthorizationToken', Resource: '*' }",
    "              - { Effect: Allow, Action: ['ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer', 'ecr:BatchCheckLayerAvailability'], Resource: { 'Fn::GetAtt': [Repository, Arn] } }",
    '              - Effect: Allow',
    "                Action: 'ssm:GetParametersByPath'",
    '                Resource:',
    "                  - Fn::Sub: 'arn:${AWS::Partition}:ssm:${AWS::Region}:${AWS::AccountId}:parameter/${Name}'",
    "                  - Fn::Sub: 'arn:${AWS::Partition}:ssm:${AWS::Region}:${AWS::AccountId}:parameter/${Name}/*'",
    '              - Effect: Allow',
    "                Action: 'kms:Decrypt'",
    "                Resource: '*'",
    '                Condition:',
    "                  StringEquals: { 'kms:ViaService': { 'Fn::Sub': 'ssm.${AWS::Region}.amazonaws.com' } }",
    ...(p.ses ? ["              - { Effect: Allow, Action: ['ses:SendEmail', 'ses:SendRawEmail'], Resource: '*' }"] : []),
    '  InstanceProfile:',
    "    Type: 'AWS::IAM::InstanceProfile'",
    '    Properties:',
    '      Roles: [{ Ref: Role }]',
    '  # A fixed address, so SITE_ORIGIN is known before the server starts.',
    '  Address:',
    "    Type: 'AWS::EC2::EIP'",
    '    Properties:',
    '      Domain: vpc',
    '  # The user data sits in a launch template: a new image is a new template',
    '  # version, which replaces the server so it starts from scratch.',
    '  LaunchTemplate:',
    "    Type: 'AWS::EC2::LaunchTemplate'",
    '    Condition: HasImage',
    '    Properties:',
    '      LaunchTemplateData:',
    `        # ${hopNote(p)}`,
    `        MetadataOptions: { HttpEndpoint: enabled, HttpTokens: required, HttpPutResponseHopLimit: ${hopLimit(p)} }`,
    '        BlockDeviceMappings:',
    '          - { DeviceName: /dev/xvda, Ebs: { Encrypted: true, VolumeType: gp3, VolumeSize: 16 } }',
    '        UserData:',
    '          Fn::Base64:',
    '            Fn::Sub: |',
    ...script.map((l) => `              ${l}`),
    '  Server:',
    "    Type: 'AWS::EC2::Instance'",
    '    Condition: HasImage',
    '    Properties:',
    '      ImageId: { Ref: AmiId }',
    '      InstanceType: { Ref: InstanceType }',
    '      IamInstanceProfile: { Ref: InstanceProfile }',
    "      SecurityGroupIds: [{ 'Fn::GetAtt': [SecurityGroup, GroupId] }]",
    '      LaunchTemplate:',
    '        LaunchTemplateId: { Ref: LaunchTemplate }',
    "        Version: { 'Fn::GetAtt': [LaunchTemplate, LatestVersionNumber] }",
    '      Tags: [{ Key: Name, Value: { Ref: Name } }]',
    '  AddressAssociation:',
    "    Type: 'AWS::EC2::EIPAssociation'",
    '    Condition: HasImage',
    '    Properties:',
    "      AllocationId: { 'Fn::GetAtt': [Address, AllocationId] }",
    '      InstanceId: { Ref: Server }',
    'Outputs:',
    '  Registry:',
    "    Value: { 'Fn::GetAtt': [Repository, RepositoryUri] }",
    '  Url:',
    '    Description: Plain HTTP. Put TLS in front before real traffic (see the note above the security group).',
    "    Value: { 'Fn::Sub': 'http://${Address}' }",
  ]);
}

function lambdaCloudFormation(p: InfraProject): string {
  return wrapped('#', [
    "AWSTemplateFormatVersion: '2010-09-09'",
    `Description: ${p.name} on AWS Lambda through Lambda Web Adapter`,
    'Parameters:',
    '  Name:',
    '    Type: String',
    `    Default: ${p.name}`,
    '  Image:',
    '    Type: String',
    "    Default: ''",
    '    Description: The image to run, as pushed to the registry. Empty on the first deployment, which creates the registry only.',
    '  SiteOrigin:',
    '    Type: String',
    "    Default: ''",
    '    Description: The public address, from the Url output after the first deployment with an image, or your own domain.',
    'Conditions:',
    '  HasImage:',
    '    Fn::Not:',
    "      - Fn::Equals: [{ Ref: Image }, '']",
    '  HasOrigin:',
    '    Fn::Not:',
    "      - Fn::Equals: [{ Ref: SiteOrigin }, '']",
    'Resources:',
    '  Repository:',
    "    Type: 'AWS::ECR::Repository'",
    '    Properties:',
    '      RepositoryName: { Ref: Name }',
    '      ImageScanningConfiguration: { ScanOnPush: true }',
    '  Role:',
    "    Type: 'AWS::IAM::Role'",
    '    Properties:',
    '      AssumeRolePolicyDocument:',
    "        Version: '2012-10-17'",
    '        Statement:',
    "          - { Effect: Allow, Principal: { Service: lambda.amazonaws.com }, Action: 'sts:AssumeRole' }",
    '      ManagedPolicyArns:',
    "        - Fn::Sub: 'arn:${AWS::Partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole'",
    ...(p.ses
      ? [
          '      Policies:',
          '        - PolicyName: email',
          '          PolicyDocument:',
          "            Version: '2012-10-17'",
          "            Statement: [{ Effect: Allow, Action: ['ses:SendEmail', 'ses:SendRawEmail'], Resource: '*' }]",
        ]
      : []),
    '  # Logs kept for a month, not forever.',
    '  Logs:',
    "    Type: 'AWS::Logs::LogGroup'",
    '    Properties:',
    "      LogGroupName: { 'Fn::Sub': '/aws/lambda/${Name}' }",
    '      RetentionInDays: 30',
    '  Function:',
    "    Type: 'AWS::Lambda::Function'",
    '    Condition: HasImage',
    '    DependsOn: Logs',
    '    Properties:',
    '      FunctionName: { Ref: Name }',
    '      PackageType: Image',
    '      Code: { ImageUri: { Ref: Image } }',
    '      Architectures: [x86_64]',
    "      Role: { 'Fn::GetAtt': [Role, Arn] }",
    '      MemorySize: 512',
    `      Timeout: ${lambdaTimeout(p)}`,
    '      Environment:',
    '        Variables:',
    "          PEXIS_CLIENT_ADDRESS_FROM: lambda",
    "          PEXIS_ORIGIN_HOSTS: '*.on.aws'",
    "          SITE_ORIGIN: { 'Fn::If': [HasOrigin, { Ref: SiteOrigin }, { Ref: 'AWS::NoValue' }] }",
    '  # A public address that streams responses.',
    '  Url:',
    "    Type: 'AWS::Lambda::Url'",
    '    Condition: HasImage',
    '    Properties:',
    '      TargetFunctionArn: { Ref: Function }',
    '      AuthType: NONE',
    '      InvokeMode: RESPONSE_STREAM',
    `  # ${LWA_NOTE}`,
    '  UrlPermission:',
    "    Type: 'AWS::Lambda::Permission'",
    '    Condition: HasImage',
    '    Properties:',
    '      FunctionName: { Ref: Function }',
    "      Action: 'lambda:InvokeFunctionUrl'",
    "      Principal: '*'",
    '      FunctionUrlAuthType: NONE',
    '  InvokePermission:',
    "    Type: 'AWS::Lambda::Permission'",
    '    Condition: HasImage',
    '    Properties:',
    '      FunctionName: { Ref: Function }',
    "      Action: 'lambda:InvokeFunction'",
    "      Principal: '*'",
    '      InvokedViaFunctionUrl: true',
    ...(p.jobs
      ? [
          `  # ${JOBS_NOTE}`,
          '  JobsSchedule:',
          "    Type: 'AWS::Events::Rule'",
          '    Condition: HasImage',
          '    Properties:',
          "      ScheduleExpression: 'rate(1 minute)'",
          '      Targets:',
          "        - { Id: app, Arn: { 'Fn::GetAtt': [Function, Arn] } }",
          '  # Only this schedule may invoke the function this way.',
          '  JobsPermission:',
          "    Type: 'AWS::Lambda::Permission'",
          '    Condition: HasImage',
          '    Properties:',
          '      FunctionName: { Ref: Function }',
          "      Action: 'lambda:InvokeFunction'",
          '      Principal: events.amazonaws.com',
          "      SourceArn: { 'Fn::GetAtt': [JobsSchedule, Arn] }",
        ]
      : []),
    'Outputs:',
    '  Registry:',
    "    Value: { 'Fn::GetAtt': [Repository, RepositoryUri] }",
    '  Url:',
    '    Condition: HasImage',
    "    Value: { 'Fn::GetAtt': [Url, FunctionUrl] }",
  ]);
}

function lambdaSam(p: InfraProject): string {
  const dockerfile = p.app === '.' ? 'Dockerfile' : `${p.app}/Dockerfile`;
  const context = p.context === '.' ? '..' : `../${p.context}`;
  return wrapped('#', [
    "AWSTemplateFormatVersion: '2010-09-09'",
    "Transform: 'AWS::Serverless-2016-10-31'",
    `Description: ${p.name} on AWS Lambda through Lambda Web Adapter`,
    'Parameters:',
    '  SiteOrigin:',
    '    Type: String',
    "    Default: ''",
    '    Description: The public address, from the Url output after the first deployment, or your own domain.',
    'Conditions:',
    '  HasOrigin:',
    '    Fn::Not:',
    "      - Fn::Equals: [{ Ref: SiteOrigin }, '']",
    'Resources:',
    '  App:',
    "    Type: 'AWS::Serverless::Function'",
    '    Properties:',
    '      PackageType: Image',
    '      Architectures: [x86_64]',
    '      MemorySize: 512',
    `      Timeout: ${lambdaTimeout(p)}`,
    '      Environment:',
    '        Variables:',
    "          PEXIS_CLIENT_ADDRESS_FROM: lambda",
    "          PEXIS_ORIGIN_HOSTS: '*.on.aws'",
    "          SITE_ORIGIN: { 'Fn::If': [HasOrigin, { Ref: SiteOrigin }, { Ref: 'AWS::NoValue' }] }",
    '      # SAM adds both permissions a public function URL needs.',
    '      FunctionUrlConfig:',
    '        AuthType: NONE',
    '        InvokeMode: RESPONSE_STREAM',
    ...(p.ses ? ["      Policies:", "        - Statement: [{ Effect: Allow, Action: ['ses:SendEmail', 'ses:SendRawEmail'], Resource: '*' }]"] : []),
    ...(p.jobs
      ? [
          `      # ${JOBS_NOTE} SAM limits the permission to this schedule.`,
          '      Events:',
          '        Jobs:',
          '          Type: Schedule',
          '          Properties:',
          "            Schedule: 'rate(1 minute)'",
        ]
      : []),
    '    Metadata:',
    `      Dockerfile: ${dockerfile}`,
    `      DockerContext: ${context}`,
    '      DockerTag: latest',
    '  # Logs kept for a month, not forever.',
    '  Logs:',
    "    Type: 'AWS::Logs::LogGroup'",
    '    Properties:',
    "      LogGroupName: { 'Fn::Sub': '/aws/lambda/${App}' }",
    '      RetentionInDays: 30',
    'Outputs:',
    '  Url:',
    "    Value: { 'Fn::GetAtt': [AppUrl, FunctionUrl] }",
  ]);
}

// --- CDK -----------------------------------------------------------------------

function cdk(p: InfraProject, program: string): ManagedFile[] {
  return [
    // JSON holds no comments for the pexis lines, so this is written once and is yours after.
    { path: 'infra/cdk.json', content: `${JSON.stringify({ app: 'node app.ts' }, null, 2)}\n`, once: true },
    { path: 'infra/app.ts', content: program },
  ];
}

// The CDK builds the image from the Dockerfile and pushes it itself. It
// copies the build folder first and reads only a plain .dockerignore, so the
// same list goes in `exclude`; without it the copy would include cdk.out itself.
const assetDirectory = (p: InfraProject) => `new URL(${JSON.stringify(`${p.context === '.' ? '..' : `../${p.context}`}/`)}, import.meta.url).pathname`;
const assetOptions = (p: InfraProject, platform: 'LINUX_ARM64' | 'LINUX_AMD64') =>
  `file: ${JSON.stringify(p.app === '.' ? 'Dockerfile' : `${p.app}/Dockerfile`)}, platform: assets.Platform.${platform}, exclude: ${JSON.stringify(IGNORED).replace(/"/g, "'").replace(/,/g, ', ')}`;

function imageAsset(p: InfraProject, platform: 'LINUX_ARM64' | 'LINUX_AMD64'): string {
  return `{ directory: ${assetDirectory(p)}, ${assetOptions(p, platform)} }`;
}

function ec2Cdk(p: InfraProject): string {
  const script = userData({ image: '${image.imageUri}', region: '${stack.region}', name: `${p.name}`, origin: 'http://${address.attrPublicIp}' });
  return wrapped('//', [
    "import * as cdk from 'aws-cdk-lib';",
    "import { aws_ec2 as ec2, aws_ecr_assets as assets, aws_iam as iam } from 'aws-cdk-lib';",
    '',
    'const app = new cdk.App();',
    `const stack = new cdk.Stack(app, ${JSON.stringify(p.name)}, { env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? ${JSON.stringify(p.region)} } });`,
    '',
    `const image = new assets.DockerImageAsset(stack, 'Image', ${imageAsset(p, 'LINUX_ARM64')});`,
    "const vpc = ec2.Vpc.fromLookup(stack, 'Vpc', { isDefault: true });",
    '',
    ...EC2_PLAIN_HTTP.map((l) => `// ${l}`),
    '// Only the app is public. No SSH port: reach the server with Session Manager.',
    "const web = new ec2.SecurityGroup(stack, 'Web', { vpc, allowAllIpv6Outbound: true });",
    "web.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), 'HTTP');",
    "web.addIngressRule(ec2.Peer.anyIpv6(), ec2.Port.tcp(80), 'HTTP');",
    '',
    "const role = new iam.Role(stack, 'Role', {",
    "  assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com'),",
    "  managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonSSMManagedInstanceCore')],",
    '});',
    'image.repository.grantPull(role);',
    '// Settings and secrets live in Parameter Store under /NAME/.',
    `const parameters = stack.formatArn({ service: 'ssm', resource: 'parameter', resourceName: ${JSON.stringify(p.name)} });`,
    "role.addToPolicy(new iam.PolicyStatement({ actions: ['ssm:GetParametersByPath'], resources: [parameters, `${parameters}/*`] }));",
    "role.addToPolicy(new iam.PolicyStatement({ actions: ['kms:Decrypt'], resources: ['*'], conditions: { StringEquals: { 'kms:ViaService': `ssm.${stack.region}.amazonaws.com` } } }));",
    ...(p.ses ? ["role.addToPolicy(new iam.PolicyStatement({ actions: ['ses:SendEmail', 'ses:SendRawEmail'], resources: ['*'] }));"] : []),
    '',
    '// A fixed address, so SITE_ORIGIN is known before the server starts.',
    "const address = new ec2.CfnEIP(stack, 'Address', { domain: 'vpc' });",
    '',
    `// ${hopNote(p)}`,
    `const metadata = new ec2.LaunchTemplate(stack, 'Metadata', { httpTokens: ec2.LaunchTemplateHttpTokens.REQUIRED, httpPutResponseHopLimit: ${hopLimit(p)} });`,
    "const server = new ec2.Instance(stack, 'Server', {",
    '  vpc,',
    '  vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },',
    "  instanceType: new ec2.InstanceType('t4g.small'),",
    '  machineImage: ec2.MachineImage.latestAmazonLinux2023({ cpuType: ec2.AmazonLinuxCpuType.ARM_64 }),',
    '  role,',
    '  securityGroup: web,',
    "  blockDevices: [{ deviceName: '/dev/xvda', volume: ec2.BlockDeviceVolume.ebs(16, { encrypted: true, volumeType: ec2.EbsDeviceVolumeType.GP3 }) }],",
    `  userData: ec2.UserData.custom(\`${jsTemplate(script)}\`),`,
    '  // A new image means a new server, started from scratch.',
    '  userDataCausesReplacement: true,',
    '});',
    '(server.node.defaultChild as ec2.CfnInstance).launchTemplate = { launchTemplateId: metadata.launchTemplateId, version: metadata.latestVersionNumber };',
    "new ec2.CfnEIPAssociation(stack, 'Attach', { allocationId: address.attrAllocationId, instanceId: server.instanceId });",
    '',
    "new cdk.CfnOutput(stack, 'Url', { value: `http://${address.attrPublicIp}`, description: 'Plain HTTP: put TLS in front before real traffic (see the note above the security group).' });",
  ]);
}

function lambdaCdk(p: InfraProject): string {
  return wrapped('//', [
    "import * as cdk from 'aws-cdk-lib';",
    `import { aws_ecr_assets as assets, ${p.jobs ? 'aws_events as events, aws_events_targets as targets, ' : ''}aws_iam as iam, aws_lambda as lambda, aws_logs as logs } from 'aws-cdk-lib';`,
    '',
    'const app = new cdk.App();',
    `const stack = new cdk.Stack(app, ${JSON.stringify(p.name)}, { env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? ${JSON.stringify(p.region)} } });`,
    "// The public address, after the first deploy: npx cdk deploy -c siteOrigin=https://…",
    "const siteOrigin: string | undefined = app.node.tryGetContext('siteOrigin');",
    '',
    "const fn = new lambda.DockerImageFunction(stack, 'Function', {",
    `  code: lambda.DockerImageCode.fromImageAsset(${assetDirectory(p)}, { ${assetOptions(p, 'LINUX_AMD64')} }),`,
    '  architecture: lambda.Architecture.X86_64,',
    '  memorySize: 512,',
    `  timeout: cdk.Duration.seconds(${lambdaTimeout(p)}),`,
    "  environment: { PEXIS_CLIENT_ADDRESS_FROM: 'lambda', PEXIS_ORIGIN_HOSTS: '*.on.aws', ...(siteOrigin ? { SITE_ORIGIN: siteOrigin } : {}) },",
    '  // Logs kept for a month, not forever.',
    "  logGroup: new logs.LogGroup(stack, 'Logs', { retention: logs.RetentionDays.ONE_MONTH }),",
    '});',
    ...(p.ses ? ["fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['ses:SendEmail', 'ses:SendRawEmail'], resources: ['*'] }));"] : []),
    '',
    '// A public address that streams responses; the CDK adds both permissions it needs.',
    'const url = fn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE, invokeMode: lambda.InvokeMode.RESPONSE_STREAM });',
    "new cdk.CfnOutput(stack, 'Url', { value: url.url });",
    ...(p.jobs
      ? ['', `// ${JOBS_NOTE} The target limits the permission to this schedule.`, "new events.Rule(stack, 'Jobs', { schedule: events.Schedule.rate(cdk.Duration.minutes(1)), targets: [new targets.LambdaFunction(fn)] });"]
      : []),
  ]);
}

// --- Pulumi --------------------------------------------------------------------

function pulumi(p: InfraProject, program: string): ManagedFile[] {
  return [
    {
      path: 'infra/Pulumi.yaml',
      content: wrapped('#', [
        `name: ${p.name}`,
        'runtime:',
        '  name: nodejs',
        '  options:',
        '    # Node 24 runs TypeScript itself, so no compiler step is needed.',
        '    typescript: false',
        'main: index.ts',
      ]),
    },
    { path: 'infra/index.ts', content: program },
  ];
}

function ec2Pulumi(p: InfraProject): string {
  const script = userData({ image: '${image}', region: '${region}', name: `${p.name}`, origin: 'http://${address.publicIp}' });
  return wrapped('//', [
    "import * as pulumi from '@pulumi/pulumi';",
    "import * as aws from '@pulumi/aws';",
    '',
    'const config = new pulumi.Config();',
    `const name = config.get('name') ?? ${JSON.stringify(p.name)};`,
    "// The image to run, as pushed to the registry. Empty on the first `pulumi up`, which creates the registry only.",
    "const image = config.get('image') ?? '';",
    `const region = new pulumi.Config('aws').get('region') ?? ${JSON.stringify(p.region)};`,
    'const account = aws.getCallerIdentityOutput().accountId;',
    '',
    "const repository = new aws.ecr.Repository('app', { name, imageScanningConfiguration: { scanOnPush: true } });",
    "const ami = aws.ssm.getParameterOutput({ name: '" + AL2023_ARM + "' });",
    'const vpc = aws.ec2.getVpcOutput({ default: true });',
    '',
    ...EC2_PLAIN_HTTP.map((l) => `// ${l}`),
    '// Only the app is public. No SSH port: reach the server with Session Manager.',
    "const web = new aws.ec2.SecurityGroup('web', {",
    '  vpcId: vpc.id,',
    "  ingress: [{ description: 'HTTP', protocol: 'tcp', fromPort: 80, toPort: 80, cidrBlocks: ['0.0.0.0/0'], ipv6CidrBlocks: ['::/0'] }],",
    "  egress: [{ protocol: '-1', fromPort: 0, toPort: 0, cidrBlocks: ['0.0.0.0/0'], ipv6CidrBlocks: ['::/0'] }],",
    '});',
    '',
    "const role = new aws.iam.Role('server', { assumeRolePolicy: aws.iam.assumeRolePolicyForPrincipal({ Service: 'ec2.amazonaws.com' }) });",
    "new aws.iam.RolePolicyAttachment('session-manager', { role: role.name, policyArn: aws.iam.ManagedPolicy.AmazonSSMManagedInstanceCore });",
    "new aws.iam.RolePolicy('server', {",
    '  role: role.id,',
    '  policy: pulumi.jsonStringify({',
    "    Version: '2012-10-17',",
    '    Statement: [',
    "      { Effect: 'Allow', Action: 'ecr:GetAuthorizationToken', Resource: '*' },",
    "      { Effect: 'Allow', Action: ['ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer', 'ecr:BatchCheckLayerAvailability'], Resource: repository.arn },",
    "      { Effect: 'Allow', Action: 'ssm:GetParametersByPath', Resource: [pulumi.interpolate`arn:aws:ssm:${region}:${account}:parameter/${name}`, pulumi.interpolate`arn:aws:ssm:${region}:${account}:parameter/${name}/*`] },",
    "      { Effect: 'Allow', Action: 'kms:Decrypt', Resource: '*', Condition: { StringEquals: { 'kms:ViaService': `ssm.${region}.amazonaws.com` } } },",
    ...(p.ses ? ["      { Effect: 'Allow', Action: ['ses:SendEmail', 'ses:SendRawEmail'], Resource: '*' },"] : []),
    '    ],',
    '  }),',
    '});',
    "const profile = new aws.iam.InstanceProfile('server', { role: role.name });",
    '',
    '// A fixed address, so SITE_ORIGIN is known before the server starts.',
    "const address = new aws.ec2.Eip('address', { domain: 'vpc' });",
    '',
    'export const registry = repository.repositoryUrl;',
    '// Plain HTTP: put TLS in front before real traffic (see the note above the security group).',
    'export const url = pulumi.interpolate`http://${address.publicIp}`;',
    '',
    'if (image) {',
    "  const server = new aws.ec2.Instance('server', {",
    '    ami: ami.value,',
    "    instanceType: config.get('instanceType') ?? 't4g.small',",
    '    iamInstanceProfile: profile.name,',
    '    vpcSecurityGroupIds: [web.id],',
    `    // ${hopNote(p)}`,
    `    metadataOptions: { httpEndpoint: 'enabled', httpTokens: 'required', httpPutResponseHopLimit: ${hopLimit(p)} },`,
    "    rootBlockDevice: { encrypted: true, volumeType: 'gp3', volumeSize: 16 },",
    `    userData: pulumi.interpolate\`${jsTemplate(script)}\`,`,
    '    // A new image means a new server, started from scratch.',
    '    userDataReplaceOnChange: true,',
    '    tags: { Name: name },',
    '  });',
    "  new aws.ec2.EipAssociation('address', { instanceId: server.id, allocationId: address.allocationId });",
    '}',
  ]);
}

function lambdaPulumi(p: InfraProject): string {
  return wrapped('//', [
    "import * as pulumi from '@pulumi/pulumi';",
    "import * as aws from '@pulumi/aws';",
    '',
    'const config = new pulumi.Config();',
    `const name = config.get('name') ?? ${JSON.stringify(p.name)};`,
    "// The image to run, as pushed to the registry. Empty on the first `pulumi up`, which creates the registry only.",
    "const image = config.get('image') ?? '';",
    "// The public address, from the url output after the first `pulumi up` with an image.",
    "const siteOrigin = config.get('siteOrigin');",
    '',
    "const repository = new aws.ecr.Repository('app', { name, imageScanningConfiguration: { scanOnPush: true } });",
    "const role = new aws.iam.Role('function', { assumeRolePolicy: aws.iam.assumeRolePolicyForPrincipal({ Service: 'lambda.amazonaws.com' }) });",
    "new aws.iam.RolePolicyAttachment('logs', { role: role.name, policyArn: aws.iam.ManagedPolicy.AWSLambdaBasicExecutionRole });",
    ...(p.ses ? ["new aws.iam.RolePolicy('email', { role: role.id, policy: JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['ses:SendEmail', 'ses:SendRawEmail'], Resource: '*' }] }) });"] : []),
    '// Logs kept for a month, not forever.',
    "new aws.cloudwatch.LogGroup('logs', { name: `/aws/lambda/${name}`, retentionInDays: 30 });",
    '',
    'export const registry = repository.repositoryUrl;',
    'export let url: pulumi.Output<string> | undefined;',
    '',
    'if (image) {',
    "  const fn = new aws.lambda.Function('app', {",
    '    name,',
    "    packageType: 'Image',",
    '    imageUri: image,',
    "    architectures: ['x86_64'],",
    '    role: role.arn,',
    '    memorySize: 512,',
    `    timeout: ${lambdaTimeout(p)},`,
    "    environment: { variables: { PEXIS_CLIENT_ADDRESS_FROM: 'lambda', PEXIS_ORIGIN_HOSTS: '*.on.aws', ...(siteOrigin ? { SITE_ORIGIN: siteOrigin } : {}) } },",
    '  });',
    '  // A public address that streams responses.',
    "  const functionUrl = new aws.lambda.FunctionUrl('app', { functionName: fn.name, authorizationType: 'NONE', invokeMode: 'RESPONSE_STREAM' });",
    `  // ${LWA_NOTE}`,
    "  new aws.lambda.Permission('url', { function: fn.name, action: 'lambda:InvokeFunctionUrl', principal: '*', functionUrlAuthType: 'NONE' });",
    "  new aws.lambda.Permission('invoke', { function: fn.name, action: 'lambda:InvokeFunction', principal: '*', invokedViaFunctionUrl: true });",
    '  url = functionUrl.functionUrl;',
    ...(p.jobs
      ? [
          `  // ${JOBS_NOTE}`,
          "  const jobs = new aws.cloudwatch.EventRule('jobs', { scheduleExpression: 'rate(1 minute)' });",
          "  new aws.cloudwatch.EventTarget('jobs', { rule: jobs.name, arn: fn.arn });",
          '  // Only this schedule may invoke the function this way.',
          "  new aws.lambda.Permission('jobs', { function: fn.name, action: 'lambda:InvokeFunction', principal: 'events.amazonaws.com', sourceArn: jobs.arn });",
        ]
      : []),
    '}',
  ]);
}

function cloudRunPulumi(p: InfraProject): string {
  return wrapped('//', [
    "import * as pulumi from '@pulumi/pulumi';",
    "import * as gcp from '@pulumi/gcp';",
    '',
    'const config = new pulumi.Config();',
    `const name = config.get('name') ?? ${JSON.stringify(p.name)};`,
    "// The image to run, as pushed to the registry. Empty on the first `pulumi up`, which creates the registry only.",
    "const image = config.get('image') ?? '';",
    "const gcpConfig = new pulumi.Config('gcp');",
    "const project = gcpConfig.require('project');",
    `const region = gcpConfig.get('region') ?? ${JSON.stringify(p.region)};`,
    '',
    "const services = ['run.googleapis.com', 'artifactregistry.googleapis.com'].map((service) => new gcp.projects.Service(service, { service, disableOnDestroy: false }));",
    "const repository = new gcp.artifactregistry.Repository('app', { repositoryId: name, location: region, format: 'DOCKER' }, { dependsOn: services });",
    '// Its own identity with no roles, instead of the default one, which can edit the whole project.',
    "const account = new gcp.serviceaccount.Account('app', { accountId: name.slice(0, 30), displayName: `${name} (Cloud Run)` });",
    "// Cloud Run's address is known before the service exists, so SITE_ORIGIN can be set at once.",
    'const projectNumber = gcp.organizations.getProjectOutput({ projectId: project }).number;',
    'const origin = pulumi.interpolate`https://${name}-${projectNumber}.${region}.run.app`;',
    '',
    'export const registry = pulumi.interpolate`${region}-docker.pkg.dev/${project}/${repository.repositoryId}`;',
    'export const url = origin;',
    '',
    'if (image) {',
    "  const service = new gcp.cloudrunv2.Service('app', {",
    '    name,',
    '    location: region,',
    "    ingress: 'INGRESS_TRAFFIC_ALL',",
    '    template: {',
    '      serviceAccount: account.email,',
    '      scaling: { maxInstanceCount: 10 },',
    `      containers: [{ image, ports: { containerPort: ${PORT} }, envs: [{ name: 'SITE_ORIGIN', value: origin }] }],`,
    '    },',
    '  }, { dependsOn: services });',
    "  new gcp.cloudrunv2.ServiceIamMember('public', { name: service.name, location: region, role: 'roles/run.invoker', member: 'allUsers' });",
    '}',
  ]);
}

function azurePulumi(p: InfraProject): string {
  return wrapped('//', [
    "import * as pulumi from '@pulumi/pulumi';",
    "import * as azure from '@pulumi/azure-native';",
    '',
    'const config = new pulumi.Config();',
    `const name = config.get('name') ?? ${JSON.stringify(p.name)};`,
    "// The image to run, as pushed to the registry. Empty on the first `pulumi up`, which creates the registry only.",
    "const image = config.get('image') ?? '';",
    `const location = new pulumi.Config('azure-native').get('location') ?? ${JSON.stringify(p.region)};`,
    '',
    "const group = new azure.resources.ResourceGroup('app', { resourceGroupName: name, location });",
    '// No admin password: the app pulls with its own identity.',
    "const registry = new azure.containerregistry.Registry('app', { resourceGroupName: group.name, location, sku: { name: 'Basic' }, adminUserEnabled: false });",
    "const logs = new azure.operationalinsights.Workspace('logs', { resourceGroupName: group.name, location, sku: { name: 'PerGB2018' }, retentionInDays: 30 });",
    'const logKeys = azure.operationalinsights.getSharedKeysOutput({ resourceGroupName: group.name, workspaceName: logs.name });',
    "const environment = new azure.app.ManagedEnvironment('env', {",
    '  resourceGroupName: group.name,',
    '  location,',
    "  appLogsConfiguration: { destination: 'log-analytics', logAnalyticsConfiguration: { customerId: logs.customerId, sharedKey: logKeys.apply((k) => k.primarySharedKey ?? '') } },",
    '});',
    "const identity = new azure.managedidentity.UserAssignedIdentity('app', { resourceGroupName: group.name, location });",
    '// AcrPull: the identity may pull images and nothing else.',
    "const subscription = azure.authorization.getClientConfigOutput().subscriptionId;",
    "const pull = new azure.authorization.RoleAssignment('pull', {",
    '  scope: registry.id,',
    "  principalId: identity.principalId,",
    "  principalType: 'ServicePrincipal',",
    "  roleDefinitionId: pulumi.interpolate`/subscriptions/${subscription}/providers/Microsoft.Authorization/roleDefinitions/7f951dda-4ed3-4680-a7ca-43fe172d538d`,",
    '});',
    'const origin = pulumi.interpolate`https://${name}.${environment.defaultDomain}`;',
    '',
    'export const registryServer = registry.loginServer;',
    'export const url = origin;',
    '',
    'if (image) {',
    "  new azure.app.ContainerApp('app', {",
    '    containerAppName: name,',
    '    resourceGroupName: group.name,',
    '    location,',
    '    managedEnvironmentId: environment.id,',
    "    identity: { type: 'UserAssigned', userAssignedIdentities: [identity.id] },",
    '    configuration: {',
    `      ingress: { external: true, targetPort: ${PORT}, allowInsecure: false },`,
    '      registries: [{ server: registry.loginServer, identity: identity.id }],',
    '    },',
    '    template: {',
    "      containers: [{ name: 'app', image, resources: { cpu: 0.5, memory: '1Gi' }, env: [{ name: 'SITE_ORIGIN', value: origin }] }],",
    '      scale: { minReplicas: 0, maxReplicas: 10 },',
    '    },',
    '  }, { dependsOn: [pull] });',
    '}',
  ]);
}

// --- What to do next -------------------------------------------------------------

/** The steps after writing the files: build and push the image, deploy, set secrets. */
export function nextSteps(target: InfraTarget, tool: InfraTool, p: InfraProject): string[] {
  const buildFrom = p.context === '.' ? '.' : p.context;
  const file = p.context === '.' ? '' : ` -f ${p.app}/Dockerfile`;
  const platform = target === 'aws-ec2' ? 'linux/arm64' : 'linux/amd64';
  // Lambda refuses the attestations Docker Desktop adds by default.
  const push = (registry: string) => `docker buildx build --platform ${platform} --provenance=false --sbom=false${file} -t ${registry}:v1 --push ${buildFrom}`;
  // The app warns at startup about state kept in one server's memory; these
  // hosts run several servers or replace them, so say what fixes it up front.
  const shared = `More than one server may run: give sessions, rate limits, approvals${p.jobs ? ' and background jobs (jobStore(db))' : ''} a store from @pexis/data (connect(DATABASE_URL)), or the app warns at startup.`;
  const tls = `Not for real traffic yet: ${EC2_PLAIN_HTTP.join(' ').replace(/^Plain HTTP only: /, 'the server speaks plain HTTP, so ')}`.replace('Parameter Store.', `Parameter Store (/${p.name}/).`);
  // With streamed responses, a server that fails to start still answers 200
  // (a JSON error body), so a status check after a deploy can look fine.
  const check = 'After each deploy: curl -sI URL should show content-type: text/html. A 200 with application/octet-stream means the server failed to start; read the function\'s logs.';
  return [...steps(target, tool, p, push, buildFrom, file), ...(target === 'aws-ec2' ? [tls] : [shared]), ...(target === 'aws-lambda' ? [check] : [])];
}

function steps(target: InfraTarget, tool: InfraTool, p: InfraProject, push: (registry: string) => string, buildFrom: string, file: string): string[] {
  if (target === 'docker') return [`docker build${file} -t ${p.name} ${buildFrom}`, `docker run -p ${PORT}:${PORT} -e SITE_ORIGIN=http://localhost:${PORT} ${p.name}`, 'Then push it to your host\'s registry, and set SITE_ORIGIN to the public address there.'];
  if (target === 'cloudflare') return ['npx pexis build --target cloudflare', 'npx wrangler deploy', 'Put the address it prints in SITE_ORIGIN in wrangler.toml and deploy again. Secrets: npx wrangler secret put NAME'];
  const secrets = target === 'aws-ec2'
    ? `Settings and secrets: aws ssm put-parameter --name /${p.name}/NAME --type SecureString --value …  (the server reads /${p.name}/ at start)`
    : target === 'cloud-run' ? 'Secrets: Secret Manager, mounted as environment variables on the service.'
    : target === 'azure-container-apps' ? 'Secrets: the container app\'s secrets, referenced from its environment variables.'
    : 'Secrets: Parameter Store or Secrets Manager, read by the app at start; never in the template.';
  const login = target.startsWith('aws') ? 'aws ecr get-login-password | docker login --username AWS --password-stdin REGISTRY-HOST' : target === 'cloud-run' ? `gcloud auth configure-docker ${p.region}-docker.pkg.dev` : 'az acr login --name REGISTRY-NAME';
  const twoStep = (first: string, second: string, origin?: string) => [`1. Create the registry: ${first}`, `2. Log in and push the image: ${login}`, `   ${push('REGISTRY')}`, `3. Deploy with it: ${second}`, ...(origin ? [`4. Set the public address: ${origin}`] : []), secrets];
  switch (tool) {
    case 'terraform':
      return twoStep('cd infra && terraform init && terraform apply' + (target === 'cloud-run' ? ' -var project=PROJECT' : ''), 'terraform apply -var image=REGISTRY:v1' + (target === 'cloud-run' ? ' -var project=PROJECT' : ''), target === 'aws-lambda' ? 'terraform apply -var image=REGISTRY:v1 -var site_origin=URL (the url output)' : undefined);
    case 'pulumi':
      return twoStep('cd infra && pulumi stack init prod && ' + (target === 'cloud-run' ? 'pulumi config set gcp:project PROJECT && ' : '') + 'pulumi up', 'pulumi config set image REGISTRY:v1 && pulumi up', target === 'aws-lambda' ? 'pulumi config set siteOrigin URL && pulumi up' : undefined);
    case 'cloudformation':
      return twoStep(`aws cloudformation deploy --template-file infra/template.yaml --stack-name ${p.name} --capabilities CAPABILITY_IAM`, `aws cloudformation deploy --template-file infra/template.yaml --stack-name ${p.name} --capabilities CAPABILITY_IAM --parameter-overrides Image=REGISTRY:v1`, target === 'aws-lambda' ? 'the same with SiteOrigin=URL (the Url output) added' : undefined);
    case 'bicep':
      return twoStep(`az group create --name ${p.name} --location ${p.region} && az deployment group create --resource-group ${p.name} --template-file infra/main.bicep`, `az deployment group create --resource-group ${p.name} --template-file infra/main.bicep --parameters image=REGISTRY:v1`);
    case 'cdk':
      return [`cd infra && npx cdk bootstrap && npx cdk deploy  (the CDK builds and pushes the image itself)`, ...(target === 'aws-lambda' ? ['Then set the public address: npx cdk deploy -c siteOrigin=URL (the Url output)'] : []), secrets];
    case 'sam':
      return ['cd infra && sam build && sam deploy --guided --resolve-image-repos  (SAM builds and pushes the image itself)', 'Then set the public address: sam deploy --parameter-overrides SiteOrigin=URL (the Url output)', secrets];
    default:
      return [];
  }
}
