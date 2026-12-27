import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { documentId, readArticle, siyuanClient } from './siyuan-content.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const state = join(repo, '.siyuan-publish');
const site = 'https://lzzzzzc.github.io';
const mediaDir = 'source/media/siyuan';
const postsDir = 'source/_posts';
const { SIYUAN_TOKEN: omittedToken, ...childEnv } = process.env;
childEnv.GIT_TERMINAL_PROMPT = '0';
childEnv.GIT_SSH_COMMAND ||= 'ssh -o BatchMode=yes -o ConnectTimeout=15';

function log(message, level = 'INFO') {
  console.log(`${new Date().toISOString()} [${level}] ${message}`);
}

function run(command, args, cwd, rejectBuildErrors = false) {
  const result = spawnSync(command, args, {
    cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    encoding: 'utf8', timeout: 300_000, maxBuffer: 8 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
  if (result.status !== 0 || (rejectBuildErrors && /^(?:\s*)ERROR\b/m.test(output))) {
    throw new Error(`${command} ${args[0]} failed: ${output || result.error?.message || result.signal}`);
  }
  return result.stdout.trim();
}

function git(cwd, ...args) {
  return run('git', args, cwd);
}

async function writeArticle(directory, { id, title, tags, body, math, files }) {
  const post = `${postsDir}/siyuan-${id}.md`;
  const media = `${mediaDir}/${id}`;
  const permalink = `blog/${id}/`;
  let date = new Date().toISOString();
  let categories;
  if (existsSync(join(directory, post))) {
    const existing = await readFile(join(directory, post), 'utf8');
    const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(existing)?.[1] ?? '';
    if (!frontMatter.split(/\r?\n/).includes(`siyuan_id: ${JSON.stringify(id)}`)) {
      throw new Error(`${post} already exists and was not generated from this document.`);
    }
    const storedDate = /^date: "([^"]+)"\r?$/m.exec(frontMatter)?.[1];
    if (!storedDate || !Number.isFinite(Date.parse(storedDate))) throw new Error(`Invalid publication date in ${post}.`);
    date = storedDate;
    // Categories are assigned in Hexo, independently of SiYuan's document tags.
    categories = /^categories:[^\r\n]*(?:\r?\n[ \t]+[^\r\n]+)*/m.exec(frontMatter)?.[0];
  } else if (existsSync(join(directory, media))) {
    throw new Error(`${media} already exists without a matching generated post.`);
  }

  const frontMatter = [
    '---',
    `title: ${JSON.stringify(title)}`,
    `date: ${JSON.stringify(date)}`,
    `permalink: ${JSON.stringify(permalink)}`,
    `siyuan_id: ${JSON.stringify(id)}`,
    `tags: ${JSON.stringify(tags)}`,
    ...(categories ? [categories] : []),
    `mathjax: ${math}`,
    'disableNunjucks: true',
    '---',
  ].join('\n');

  await mkdir(join(directory, postsDir), { recursive: true });
  await writeFile(join(directory, post), `${frontMatter}\n\n${body}\n`, 'utf8');
  // This directory belongs to the matching generated post in the disposable checkout.
  await rm(join(directory, media), { recursive: true, force: true });
  if (files.size) await mkdir(join(directory, media), { recursive: true });
  for (const [name, bytes] of files) await writeFile(join(directory, media, name), bytes);
  return { post, media, permalink, files };
}

async function verifyBuild(directory, articles) {
  const localLock = await readFile(join(repo, 'package-lock.json'), 'utf8');
  const buildLock = await readFile(join(directory, 'package-lock.json'), 'utf8');
  const dependencies = join(repo, 'node_modules');
  if (localLock.replaceAll('\r\n', '\n') === buildLock.replaceAll('\r\n', '\n') && existsSync(dependencies)) {
    await symlink(dependencies, join(directory, 'node_modules'), 'junction');
  } else {
    const npm = process.env.SIYUAN_NPM_CLI || join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    run(process.execPath, [npm, 'ci', '--no-audit', '--no-fund'], directory);
  }
  run(process.execPath, [join(directory, 'node_modules', 'hexo', 'bin', 'hexo'), 'generate'], directory, true);
  for (const article of articles) {
    if (!existsSync(join(directory, 'public', article.permalink, 'index.html'))) {
      throw new Error(`Hexo generated no page for ${article.permalink}.`);
    }
    for (const [name, bytes] of article.files) {
      const generated = await readFile(join(directory, 'public', article.media.slice('source/'.length), name));
      if (!generated.equals(bytes)) throw new Error(`Hexo altered attachment ${name}.`);
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    'dry-run': { type: 'boolean' }, publish: { type: 'boolean' }, id: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node tools/siyuan-publish.mjs [--dry-run [--id DOCUMENT_ID] | --publish]');
    return;
  }
  if (values.publish && (values['dry-run'] || values.id !== undefined)) {
    throw new Error('--publish cannot be used with --dry-run or --id.');
  }
  if (values.id !== undefined && !documentId.test(values.id)) throw new Error('Invalid SiYuan document ID.');

  const api = siyuanClient();
  let rows;
  try {
    rows = await api.documents(values.id);
  } catch (error) {
    if (values.publish && error.cause?.code === 'ECONNREFUSED') {
      log('SiYuan is not running at the local API address; skipped.');
      return;
    }
    throw error;
  }
  if (!rows.length) {
    log(values.id ? `No document matched ${values.id}.` : 'No documents with the blog tag.');
    return;
  }

  const articles = [];
  for (const row of rows) {
    try {
      articles.push(await readArticle(api, row, values.id === undefined));
    } catch (error) {
      log(`Skipped ${row.id}: ${error instanceof SyntaxError ? 'Could not parse the original SiYuan document or API response.' : error.message}`, 'WARN');
      process.exitCode = 1;
    }
  }
  if (!articles.length) return;

  await mkdir(state, { recursive: true });
  const temporary = await mkdtemp(join(state, values.publish ? 'publish-' : 'preview-'));
  const directory = join(temporary, 'site');
  let keepPreview = false;
  try {
    const remote = values.publish ? git(repo, 'remote', 'get-url', 'origin') : repo;
    const sourceOptions = values.publish ? ['--depth', '1', '--branch', 'main', '--single-branch'] : ['--shared'];
    // Do not redirect a production push to a different configured push URL.
    if (values.publish && git(repo, 'remote', 'get-url', '--push', 'origin') !== remote) {
      throw new Error('Origin fetch and push URLs differ.');
    }
    git(repo, 'clone', '--no-tags', '--config', 'core.autocrlf=false', ...sourceOptions, '--', remote, directory);
    const outputs = [];
    for (const article of articles) outputs.push(await writeArticle(directory, article));

    // The checkout contains only files from the base revision and this run's exports.
    git(directory, 'add', '-A', '--', 'source');
    const changed = git(directory, 'diff', '--cached', '--name-only').length > 0;
    if (values.publish && !changed) {
      log('No changes to published posts.');
      return;
    }

    await verifyBuild(directory, outputs);
    if (!values.publish) {
      keepPreview = true;
      log(`Preview Markdown: ${join(directory, postsDir)}`);
      log(`Preview site: ${join(directory, 'public')}`);
      log(`Serve it: npm --prefix "${directory}" run server -- --ip 127.0.0.1`);
      for (const { permalink } of outputs) log(join(directory, 'public', permalink, 'index.html'));
      return;
    }

    for (const { source, original, id } of articles) {
      const current = await api.file(source);
      if (!current?.equals(original)) throw new Error(`${id} changed during the build; will retry next run.`);
    }
    const name = git(repo, 'config', '--get', 'user.name');
    const email = git(repo, 'config', '--get', 'user.email');
    git(directory, '-c', `user.name=${name}`, '-c', `user.email=${email}`, 'commit', '-m', 'Sync tagged SiYuan posts');
    git(directory, 'push', 'origin', 'HEAD:refs/heads/main');
    log(`Pushed ${git(directory, 'rev-parse', '--short', 'HEAD')}; GitHub Actions will deploy it.`);
    for (const { permalink } of outputs) log(`${site}/${permalink}`);
  } finally {
    if (!keepPreview) await rm(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => {
  log(error.cause?.code ? `${error.message} (${error.cause.code})` : error.message, 'ERROR');
  process.exitCode = 1;
});
