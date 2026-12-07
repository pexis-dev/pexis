// `pexis infra`: every target and tool it offers renders, each template keeps
// the same free practices (least privilege, IMDSv2, encrypted disks, image
// scanning, no secrets in files), a workspace app builds from the repository
// root, and running it again replaces only Pexis's part.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { devDependencies, INFRA_TARGETS, infraFiles, nextSteps, resourceName, type InfraProject, type InfraTarget, type InfraTool } from '../src/infra.js';
import { begin, END, writeManaged } from '../src/managed.js';

const project = (over: Partial<InfraProject> = {}): InfraProject => ({ name: 'my-site', region: 'us-east-1', ses: false, jobs: false, manager: 'npm', context: '.', app: '.', ...over });
const combinations = (Object.entries(INFRA_TARGETS) as [InfraTarget, { tools: readonly InfraTool[] }][]).flatMap(([target, { tools }]) => tools.map((tool) => [target, tool] as const));
const text = (target: InfraTarget, tool: InfraTool, over: Partial<InfraProject> = {}) => infraFiles(target, tool, project(over)).map((f) => f.content).join('\n');
const iacTools = (target: InfraTarget) => INFRA_TARGETS[target].tools as readonly InfraTool[];

describe('every target and tool', () => {
  it.each(combinations)('%s with %s: every file has the pexis lines, and the next steps say what to run', (target, tool) => {
    const files = infraFiles(target, tool, project());
    expect(files.length).toBeGreaterThan(0);
    for (const file of files.filter((f) => !f.once)) {
      expect(file.content).toContain(begin('infra'));
      expect(file.content.indexOf(END)).toBeGreaterThan(file.content.indexOf(begin('infra')));
      expect(file.content).not.toMatch(/\t/);
    }
    expect(nextSteps(target, tool, project()).length).toBeGreaterThan(1);
  });

  it('refuses a tool the target does not offer', () => {
    expect(() => infraFiles('cloud-run', 'cdk', project())).toThrow(/not offered/);
  });
});

describe('the container', () => {
  it('builds with the lockfile, leaves dev dependencies behind, and runs as an unprivileged user on port 8080', () => {
    const [dockerfile, ignore] = infraFiles('docker', 'docker', project());
    expect(dockerfile!.path).toBe('Dockerfile');
    expect(dockerfile!.content).toContain('npm ci');
    expect(dockerfile!.content).toContain('npx --no-install pexis build');
    expect(dockerfile!.content).toContain('npm prune --omit=dev');
    expect(dockerfile!.content).toContain('USER node');
    expect(dockerfile!.content).toContain('CMD ["node", ".pexis/build/server.js"]');
    expect(dockerfile!.content).not.toContain('lambda-adapter');
    // Named for the Dockerfile so it still applies when a workspace builds from its root.
    expect(ignore!.path).toBe('Dockerfile.dockerignore');
    for (const kept of ['**/node_modules', '**/.env', '**/*.tfstate*']) expect(ignore!.content).toContain(kept);
  });

  it('in a workspace, builds from the repository root and runs the app from its folder', () => {
    const dockerfile = infraFiles('docker', 'docker', project({ context: '../..', app: 'apps/web', manager: 'pnpm' }))[0]!.content;
    expect(dockerfile).toContain('corepack enable && pnpm install --frozen-lockfile');
    expect(dockerfile).toContain('cd apps/web && pnpm exec pexis build');
    expect(dockerfile).toContain('CMD ["node", "apps/web/.pexis/build/server.js"]');
    // What the server reads, and the workspace packages its dependencies link to.
    expect(dockerfile).toContain('for path in package.json node_modules apps/web/package.json apps/web/node_modules apps/web/.pexis/build');
    expect(dockerfile).toContain('find node_modules apps/web/node_modules -maxdepth 2 -type l');
    expect(dockerfile).toContain('COPY --from=build --chown=node:node /runtime /srv');
    expect(nextSteps('docker', 'docker', project({ context: '../..', app: 'apps/web' }))[0]).toBe('docker build -f apps/web/Dockerfile -t my-site ../..');
  });

  it('tells Lambda users to check the content type after a deploy, since a failed start answers 200', () => {
    for (const tool of ['terraform', 'cdk', 'sam', 'pulumi', 'cloudformation'] as const) {
      expect(nextSteps('aws-lambda', tool, project()).join('\n')).toContain('content-type: text/html');
    }
    expect(nextSteps('aws-ec2', 'terraform', project()).join('\n')).not.toContain('content-type: text/html');
  });

  it.each(['aws-ec2', 'aws-lambda'] as const)('%s with the CDK leaves cdk.out out of the image, or the CDK copies its output into itself', (target) => {
    // The CDK copies the build folder before building and reads only a plain .dockerignore.
    const program = infraFiles(target, 'cdk', project()).find((f) => f.path === 'infra/app.ts')!.content;
    expect(program).toMatch(/exclude: \[[^\]]*'\*\*\/cdk\.out'[^\]]*'\*\*\/node_modules'|exclude: \[[^\]]*'\*\*\/node_modules'[^\]]*'\*\*\/cdk\.out'/);
    for (const kept of ['**/.npmrc', '**/*.tfvars', '**/*.db']) expect(program).toContain(`'${kept}'`);
  });

  it.each(['npm', 'pnpm', 'yarn', 'bun'] as const)('with %s, runs the installed pexis and never fetches a package of that name', (manager) => {
    const dockerfile = infraFiles('docker', 'docker', project({ manager }))[0]!.content;
    expect(dockerfile).toContain({ npm: 'npx --no-install pexis build', pnpm: 'pnpm exec pexis build', yarn: 'yarn pexis build', bun: 'bun run pexis build' }[manager]);
    const commands = dockerfile.split('\n').filter((line) => !line.startsWith('#')).join('\n');
    expect(commands).not.toMatch(/\b(?:npx|bunx) pexis\b/);
    // .yarnrc.yml stays out of the build, so the setting the server needs from it is given.
    if (manager === 'yarn') expect(dockerfile).toContain('ENV YARN_NODE_LINKER=node-modules');
  });

  it('copies only what the server reads at run time into the image', () => {
    const dockerfile = infraFiles('aws-ec2', 'terraform', project())[0]!.content;
    const final = dockerfile.slice(dockerfile.lastIndexOf('FROM node:24-slim'));
    const copies = final.split('\n').filter((line) => line.startsWith('COPY'));
    expect(copies).toEqual([
      'COPY --from=build --chown=node:node /srv/package.json /srv/package.json',
      'COPY --from=build --chown=node:node /srv/node_modules /srv/node_modules',
      'COPY --from=build --chown=node:node /srv/.pexis/build /srv/.pexis/build',
    ]);
  });

  it.each(['docker', 'aws-ec2', 'aws-lambda', 'cloud-run', 'azure-container-apps'] as const)('%s: keeps secrets and local data out of the build, for every builder', (target) => {
    const tool = iacTools(target)[0]!;
    const files = infraFiles(target, tool, project());
    const ignores = files.filter((f) => f.path.endsWith('.dockerignore'));
    // BuildKit reads the one named for the Dockerfile; the legacy builder, sam build and Kaniko only .dockerignore.
    expect(ignores.map((f) => f.path)).toEqual(['Dockerfile.dockerignore', '.dockerignore']);
    const matches = (patterns: string[], file: string) =>
      patterns.some((pattern) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\0').replace(/\*/g, '[^/]*').replace(/\0/g, '(?:.*/)?')}$`).test(file));
    for (const ignore of ignores) {
      const patterns = ignore.content.split('\n').filter((line) => line && !line.startsWith('#'));
      for (const secret of ['.env', '.env.production', '.npmrc', 'apps/web/.yarnrc.yml', '.dev.vars', 'prod.tfvars', 'infra/terraform.tfstate', 'server.key', 'cert.pem', 'data.db', 'data.db-wal', 'local.sqlite', 'local.sqlite3', 'local.sqlite3-shm', '.git', 'node_modules']) {
        expect(matches(patterns, secret), `${ignore.path}: ${secret}`).toBe(true);
      }
      for (const source of ['app.tsx', 'pages/index.tsx', 'package.json', 'package-lock.json', 'public/logo.svg']) expect(matches(patterns, source), source).toBe(false);
    }
  });

  it('writes .dockerignore where a workspace builds from, and asks before replacing one it did not write', async () => {
    const files = infraFiles('docker', 'docker', project({ context: '../..', app: 'apps/web' }));
    expect(files.map((f) => f.path)).toContain('../../.dockerignore');
    const disk = new Map<string, string>([['/repo/.dockerignore', 'dist\n']]);
    const asked: string[] = [];
    const result = await writeManaged({ command: 'infra', base: '/repo/apps/web', files, ask: async (q) => (asked.push(q), 'n'), read: (path) => disk.get(path), write: (path, content) => void disk.set(path, content) });
    expect(result.ok).toBe(false);
    expect(asked.some((q) => q.includes('../../.dockerignore exists and was not written by pexis infra'))).toBe(true);
    expect(disk.get('/repo/.dockerignore')).toBe('dist\n');
    expect(disk.get('/repo/apps/web/Dockerfile.dockerignore')).toContain('**/*.tfvars');
  });

  it.each([
    ['docker', '0'],
    ['aws-ec2', '0'],
    ['cloud-run', '1'],
    ['azure-container-apps', '1'],
  ] as const)('%s: trusts X-Forwarded-For only behind a proxy that always appends the visitor’s address (PEXIS_TRUSTED_PROXIES=%s)', (target, count) => {
    const dockerfile = infraFiles(target, iacTools(target)[0]!, project())[0]!.content;
    expect(dockerfile.match(/^ENV .*PEXIS_TRUSTED_PROXIES=\d/gm)?.map((line) => line.at(-1))).toEqual([count]);
  });

  it('adds Lambda Web Adapter only for Lambda', () => {
    const dockerfile = infraFiles('aws-lambda', 'terraform', project())[0]!.content;
    expect(dockerfile).toContain('aws-lambda-adapter:1.0.0');
    expect(dockerfile).toContain('AWS_LWA_INVOKE_MODE=response_stream');
  });
});

describe('the practices each template keeps', () => {
  it.each(iacTools('aws-ec2'))('EC2 with %s: IMDSv2 only, an encrypted disk, no SSH port, settings from Parameter Store, one server', (tool) => {
    const all = text('aws-ec2', tool);
    expect(all).toMatch(/http_tokens\s*= "required"|HttpTokens: required|httpTokens: 'required'|LaunchTemplateHttpTokens\.REQUIRED/);
    // The host reads Parameter Store and pulls the image; the container needs the role only for SES.
    expect(all).toMatch(/hop_limit\s*= 1|HopLimit: 1/);
    expect(all).not.toMatch(/hop_limit\s*= 2|HopLimit: 2/);
    expect(text('aws-ec2', tool, { ses: true })).toMatch(/hop_limit\s*= 2|HopLimit: 2/);
    expect(all).toMatch(/encrypted\s*[:=] true|Encrypted: true/);
    expect(all).not.toMatch(/\b22\b/);
    expect(all).toContain('aws ssm get-parameters-by-path');
    expect(all).toContain('PEXIS_SINGLE_INSTANCE=1');
  });

  it.each(iacTools('aws-ec2'))('EC2 with %s says it is plain HTTP and must get TLS before real traffic, and takes SITE_ORIGIN from Parameter Store', (tool) => {
    const all = text('aws-ec2', tool);
    expect(all).toContain('Plain HTTP only: the admin password and session cookies cross the network');
    expect(all).toContain('ACM certificate or with CloudFront');
    // The https:// address set in Parameter Store wins over the server's own.
    expect(all).toContain("grep -q '^SITE_ORIGIN=' /etc/app.env || echo 'SITE_ORIGIN=http://");
    expect(all).toMatch(/exec docker run --name app/);
    expect(all).not.toMatch(/exec docker run[^\n]*-e SITE_ORIGIN/);
    expect(nextSteps('aws-ec2', tool, project()).at(-1)).toMatch(/^Not for real traffic yet: .*plain HTTP.*SITE_ORIGIN.*PEXIS_TRUSTED_PROXIES=1 in Parameter Store \(\/my-site\/\)\.$/);
  });

  it.each(['terraform', 'cloudformation', 'pulumi'] as const)('EC2 with %s scans images on push', (tool) => {
    expect(text('aws-ec2', tool)).toMatch(/scan_on_push\s*= true|ScanOnPush: true|scanOnPush: true/);
  });

  it.each(['terraform', 'cloudformation', 'pulumi'] as const)('a public Lambda URL with %s grants both permissions it needs', (tool) => {
    const all = text('aws-lambda', tool);
    expect(all).toContain('lambda:InvokeFunctionUrl');
    expect(all).toMatch(/lambda:InvokeFunction["']/);
    expect(all).toMatch(/invoked_via_function_url\s*= true|InvokedViaFunctionUrl: true|invokedViaFunctionUrl: true/);
  });

  it.each(iacTools('aws-lambda'))('Lambda with %s answers the function URL’s own host name as the public site', (tool) => {
    expect(text('aws-lambda', tool)).toMatch(/PEXIS_ORIGIN_HOSTS\s*[:=]\s*["']\*\.on\.aws["']/);
  });

  it.each(iacTools('aws-lambda'))('Lambda with %s reads the visitor’s address from the platform, never X-Forwarded-For', (tool) => {
    const all = text('aws-lambda', tool);
    // A function URL passes on only the first, visitor-written entry.
    expect(all).not.toContain('PEXIS_TRUSTED_PROXIES');
    expect(all).toMatch(/PEXIS_CLIENT_ADDRESS_FROM\s*[:=]\s*["']?lambda/);
  });

  it('Lambda with Terraform takes the visitor’s address and the origin secret from CloudFront behind it', () => {
    const tf = text('aws-lambda', 'terraform');
    expect(tf).toContain('PEXIS_CLIENT_ADDRESS_FROM = var.behind_cloudfront ? "cloudfront" : "lambda"');
    expect(tf).toMatch(/precondition \{\s*condition\s*= !var\.behind_cloudfront \|\| length\(var\.origin_secret\) >= 16/);
    expect(tf).toMatch(/variable "origin_secret" \{[^}]*sensitive\s*= true/);
    expect(tf).toContain('PEXIS_ORIGIN_SECRET = var.origin_secret');
    expect(tf).toContain('output "origin_domain"');
  });

  it.each(combinations.filter(([target]) => target.startsWith('aws-')))('%s with %s lets the app send email through SES only when asked', (target, tool) => {
    expect(text(target, tool)).not.toContain('ses:Send');
    expect(text(target, tool, { ses: true })).toContain('ses:SendRawEmail');
  });

  it.each(iacTools('aws-lambda'))('Lambda with %s wakes the app every minute for background jobs only when it has them', (tool) => {
    const plain = text('aws-lambda', tool);
    expect(plain).not.toMatch(/rate\(1 minute\)|minutes\(1\)/);
    expect(plain).toMatch(/timeout\s*[=:] 30|Timeout: 30|seconds\(30\)/);
    const withJobs = text('aws-lambda', tool, { jobs: true });
    expect(withJobs).toMatch(/rate\(1 minute\)|Schedule\.rate\(cdk\.Duration\.minutes\(1\)\)/);
    expect(withJobs).toContain('/events');
    // Above one job's default limit of 60 seconds.
    expect(withJobs).toMatch(/timeout\s*[=:] 90|Timeout: 90|seconds\(90\)/);
    // The invoke permission names the schedule, so nothing else can use it.
    if (tool === 'terraform') expect(withJobs).toMatch(/principal\s*= "events\.amazonaws\.com"\n\s*source_arn\s*= aws_cloudwatch_event_rule\.jobs\[0\]\.arn/);
    if (tool === 'cloudformation') expect(withJobs).toMatch(/Principal: events\.amazonaws\.com\n\s*SourceArn: \{ 'Fn::GetAtt': \[JobsSchedule, Arn\] \}/);
    if (tool === 'pulumi') expect(withJobs).toContain("principal: 'events.amazonaws.com', sourceArn: jobs.arn");
    if (tool === 'sam') expect(withJobs).toMatch(/Events:\n\s*Jobs:\n\s*Type: Schedule/);
    if (tool === 'cdk') expect(withJobs).toContain('targets: [new targets.LambdaFunction(fn)]');
  });

  it('finds background jobs in the app\'s dependencies when run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pexis-infra-'));
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'my-site', dependencies: { '@pexis/jobs': '0.1.7' } }));
      writeFileSync(join(dir, 'package-lock.json'), '{}');
      const out = execFileSync(process.execPath, [fileURLToPath(new URL('../dist/cli.js', import.meta.url)), 'infra', '--target', 'aws-lambda', '--tool', 'terraform'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      expect(readFileSync(join(dir, 'infra/main.tf'), 'utf8')).toContain('schedule_expression = "rate(1 minute)"');
      expect(out).toContain('background jobs (jobStore(db))');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adds a Cron Trigger on Workers only for an app with background jobs', () => {
    expect(text('cloudflare', 'wrangler')).not.toContain('crons');
    expect(text('cloudflare', 'wrangler', { jobs: true })).toContain('triggers = { crons = ["* * * * *"] }');
  });

  it('tells hosts that run several servers to share state through @pexis/data, and leaves EC2 alone', () => {
    expect(nextSteps('aws-lambda', 'sam', project()).join('\n')).toMatch(/@pexis\/data/);
    expect(nextSteps('cloud-run', 'terraform', project()).at(-1)).toMatch(/@pexis\/data/);
    expect(nextSteps('aws-ec2', 'terraform', project()).join('\n')).not.toMatch(/@pexis\/data/);
  });
});

describe('names and packages', () => {
  it('turns a package name into a cloud resource name', () => {
    expect(resourceName('@acme/Web Site')).toBe('web-site');
    expect(resourceName('2fast')).toBe('app-2fast');
    expect(resourceName(undefined)).toBe('app-pexis');
    expect(resourceName('a'.repeat(40)).length).toBe(32);
  });

  it('puts the tool packages the app needs in its dev dependencies', () => {
    expect(devDependencies('aws-ec2', 'cdk')).toEqual(['aws-cdk', 'aws-cdk-lib', 'constructs']);
    expect(devDependencies('cloud-run', 'pulumi')).toEqual(['@pulumi/pulumi', '@pulumi/gcp']);
    expect(devDependencies('azure-container-apps', 'pulumi')).toEqual(['@pulumi/pulumi', '@pulumi/azure-native']);
    expect(devDependencies('cloudflare', 'wrangler')).toEqual(['wrangler']);
    expect(devDependencies('aws-ec2', 'terraform')).toEqual([]);
  });
});

describe('running it again', () => {
  it('keeps what was added outside the pexis lines and asks before replacing a Dockerfile it did not write', async () => {
    const files = new Map<string, string>();
    const io = { read: (p: string) => files.get(p), write: (p: string, c: string) => void files.set(p, c) };
    const generated = infraFiles('aws-ec2', 'terraform', project());
    expect((await writeManaged({ command: 'infra', base: '/app', files: generated, ask: null, ...io })).ok).toBe(true);
    files.set('/app/infra/main.tf', `${files.get('/app/infra/main.tf')}\noutput "extra" { value = 1 }\n`);
    const again = await writeManaged({ command: 'infra', base: '/app', files: infraFiles('aws-ec2', 'terraform', project({ region: 'eu-west-1' })), ask: null, ...io });
    expect(again.ok).toBe(true);
    expect(files.get('/app/infra/main.tf')).toContain('eu-west-1');
    expect(files.get('/app/infra/main.tf')).toContain('output "extra"');

    // cdk.json cannot hold the pexis lines, so it is written once and then left to the app.
    const cdk = infraFiles('aws-ec2', 'cdk', project());
    await writeManaged({ command: 'infra', base: '/cdk', files: cdk, ask: null, ...io });
    files.set('/cdk/infra/cdk.json', '{ "app": "node app.ts", "context": { "flag": true } }\n');
    const cdkAgain = await writeManaged({ command: 'infra', base: '/cdk', files: cdk, ask: null, ...io });
    expect(cdkAgain.ok).toBe(true);
    expect(cdkAgain.lines).toContain('infra/cdk.json is already there; left as it was.');
    expect(files.get('/cdk/infra/cdk.json')).toContain('"flag"');

    files.set('/other/Dockerfile', 'FROM scratch\n');
    const asked: string[] = [];
    const no = await writeManaged({ command: 'infra', base: '/other', files: infraFiles('docker', 'docker', project()), ask: async (q) => (asked.push(q), ''), ...io });
    expect(no.ok).toBe(false);
    expect(asked[0]).toMatch(/not written by pexis infra/);
    expect(files.get('/other/Dockerfile')).toBe('FROM scratch\n');
  });
});
