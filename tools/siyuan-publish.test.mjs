import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = promisify(execFile);
const id = '20261216090000-blog001';
const badId = '20261216090000-blog002';
const box = '20261216090000-box0001';
const filename = 'source/_posts/siyuan-20261216090000-blog001.md';
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>';

test('publishes safe articles, updates them in place, and protects the published revision on failure', async () => {
  const workspace = join(root, '.siyuan-publish');
  await mkdir(workspace, { recursive: true });
  const temp = await mkdtemp(join(workspace, 'test-'));
  const checkout = join(temp, 'checkout');
  const origin = join(temp, 'origin.git');
  let title = '首篇：测试';
  let tag = 'blog,推理';
  let attachment = true;
  let asset = svg;
  let revision = '';
  let wantBlockedArticle = true;
  let blockedExports = 0;
  let blockType = 'NodeBlockQueryEmbed';
  const good = { id, box, path: `/${id}.sy` };
  const blocked = { id: badId, box, path: `/${badId}.sy` };
  const body = [
    '# 开始', '## 小节', '### 细节', '#### 子标题', '##### 深层', '###### 末级',
    '```sh\n# 保留代码中的注释\n```', '正文里的 # 也保留',
    '![图](<assets/fixture pic.svg> "图注")', '[附件][doc]',
    '[doc]: assets/repro.md', '[unused]: assets/not-referenced.pdf',
    '', '$x^2$', '', '```js', 'const literal = "![x](assets/example.png)";', '```',
    '', '<img src="assets/fixture%20pic.svg" alt="HTML 图">',
    '', '| GPU | 图 |', '| --- | --- |', '| 3090 | ![图](assets/fixture%20pic.svg) |',
  ].join('\n\n').replace('| GPU | 图 |\n\n| --- | --- |\n\n', '| GPU | 图 |\n| --- | --- |\n');
  const fixture = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks));
    const json = (data) => response.setHeader('Content-Type', 'application/json').end(JSON.stringify({ code: 0, data }));
    switch (request.url) {
      case '/api/query/sql': {
        const selected = /AND id = '([^']+)'/.exec(input.stmt)?.[1];
        if (!input.stmt.includes("type = 'd'") || (!selected && !input.stmt.includes("' #blog# '"))) {
          return response.writeHead(400).end();
        }
        const rows = [...(tag || selected ? [good] : []), ...(wantBlockedArticle ? [blocked] : [])];
        return json(rows.filter((row) => !selected || row.id === selected));
      }
      case '/api/export/exportMdContent':
        if (input.id === badId) blockedExports++;
        return json({ content: body + revision });
      case '/api/file/getFile':
        if (input.path === `/data/${box}/${id}.sy`) {
          return response.end(JSON.stringify({
            Type: 'NodeDocument', ID: id, Properties: { title, tags: tag }, Children: [{ Type: 'NodeMathBlock' }],
          }));
        }
        if (input.path === `/data/${box}/${badId}.sy`) {
          return response.end(JSON.stringify({
            Type: 'NodeDocument', ID: badId, Properties: { title: 'Private', tags: 'blog' },
            Children: [{ Type: blockType, TextMarkType: blockType === 'NodeTextMark' ? 'a block-ref' : '' }],
          }));
        }
        if (attachment && input.path === '/data/assets/fixture pic.svg') return response.end(asset);
        if (input.path === `/data/${box}/assets/repro.md`) return response.end('# Download as Markdown');
        return response.writeHead(202, { 'Content-Type': 'application/json' }).end('{"code":404}');
      default:
        return response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));

  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
  async function invoke(args, status = 0) {
    try {
      const { stdout } = await run(process.execPath, [join(checkout, 'tools', 'siyuan-publish.mjs'), ...args], {
        env: { ...process.env, SIYUAN_URL: `http://127.0.0.1:${fixture.address().port}` }, windowsHide: true,
      });
      assert.equal(status, 0);
      return stdout;
    } catch (error) {
      assert.equal(error.code, status, `${error.stdout ?? ''}\n${error.stderr ?? ''}`);
      return error.stdout;
    }
  }

  try {
    await mkdir(checkout);
    git(checkout, 'init', '--initial-branch=main');
    git(checkout, 'config', 'user.name', 'Fixture Publisher');
    git(checkout, 'config', 'user.email', 'publisher@example.invalid');
    for (const path of ['.gitignore', '_config.yml', '_config.shiro.yml', 'package.json', 'package-lock.json', 'layouts', 'scripts', 'source', 'tools']) {
      await cp(join(root, path), join(checkout, path), { recursive: true });
    }
    await symlink(join(root, 'node_modules'), join(checkout, 'node_modules'), 'junction');
    git(checkout, 'add', '.');
    git(checkout, 'commit', '-m', 'Create fixture site');
    git(temp, 'init', '--bare', '--initial-branch=main', origin);
    git(checkout, 'remote', 'add', 'origin', pathToFileURL(origin).href);
    git(checkout, 'push', 'origin', 'main');
    const head = () => git(origin, 'rev-parse', 'main');
    const post = () => git(origin, 'show', `main:${filename}`);
    const base = head();

    tag = '';
    const preview = await invoke(['--dry-run', '--id', id]);
    tag = 'blog,推理';
    const htmlPath = preview.split(/\r?\n/).find((line) => line.endsWith('index.html')).split('[INFO] ')[1];
    const html = await readFile(htmlPath, 'utf8');
    assert.match(html, /\/media\/siyuan\/20261216090000-blog001\/[^" ]+\.svg/);
    assert.match(html, /mathjax/i);
    assert.match(html, /<table>/);
    assert.match(html, /assets\/example\.png/);
    assert.equal(html.match(/<h1\b/g)?.length, 1);
    for (const [level, name] of [[2, '开始'], [3, '小节'], [4, '细节'], [5, '子标题'], [6, '深层'], [6, '末级']]) {
      assert.ok(html.includes(`<h${level} id="${name}"`));
    }
    for (const nav of ['tocSidebar', 'tocInline']) {
      const toc = html.split(`id="${nav}"`)[1].split('</nav>')[0];
      assert.deepEqual([...toc.matchAll(/data-target="([^"]+)"/g)].map(m => m[1]), ['开始', '小节', '细节']);
    }
    assert.equal(head(), base);

    assert.match(await invoke(['--publish'], 1), /embedded content/);
    const first = head();
    assert.notEqual(first, base);
    assert.equal(blockedExports, 0);
    assert.match(post(), /title: "首篇：测试"/);
    assert.match(post(), /tags: \["推理"\]/);
    assert.match(post(), /mathjax: true/);
    assert.match(post(), /^## 开始$/m);
    assert.match(post(), /^# 保留代码中的注释$/m);
    assert.match(post(), /^正文里的 # 也保留$/m);
    assert.match(post(), /\[doc\]: \/media\/siyuan\/[^\s]+\.md/);
    assert.match(post(), /src="\/media\/siyuan\/[^\s]+\.svg"/);
    assert.equal(git(origin, 'ls-tree', '-r', '--name-only', 'main', `source/media/siyuan/${id}`).split('\n').length, 2);
    const date = /^date: .+$/m.exec(post())[0];
    const url = /^permalink: .+$/m.exec(post())[0];

    blockType = 'NodeTextMark';
    assert.match(await invoke(['--publish'], 1), /No changes/);
    assert.equal(head(), first);
    assert.equal(blockedExports, 0);
    // A category added on the blog must survive the next SiYuan sync.
    git(checkout, 'pull', '--ff-only', 'origin', 'main');
    const category = 'categories: ["推理框架"]';
    await writeFile(join(checkout, filename), post().replace('mathjax: true', category + '\nmathjax: true') + '\n');
    git(checkout, 'commit', '-m', 'Categorize fixture', '--', filename);
    git(checkout, 'push', 'origin', 'main');
    wantBlockedArticle = false;
    title = '修改后标题';
    revision = '\n\n这里是更新后的正文。';
    asset = svg.replace('<rect', '<circle');
    await invoke(['--publish']);
    const updated = head();
    assert.notEqual(updated, first);
    assert.match(post(), /修改后标题/);
    assert.match(post(), /这里是更新后的正文/);
    assert.match(post(), /^## 开始$/m);
    assert.ok(post().includes(date) && post().includes(url) && post().includes(category));

    tag = '';
    title = '暂停时的标题';
    await invoke(['--publish']);
    assert.equal(head(), updated);
    tag = 'blog,推理';
    attachment = false;
    assert.match(await invoke(['--publish'], 1), /Missing attachment/);
    assert.equal(head(), updated);

    attachment = true;
    git(checkout, 'pull', '--ff-only', 'origin', 'main');
    await writeFile(join(checkout, 'scripts', 'break-build.js'), 'throw new Error("fixture build failure");\n');
    git(checkout, 'add', 'scripts/break-build.js');
    git(checkout, 'commit', '-m', 'Install a build failure fixture');
    git(checkout, 'push', 'origin', 'main');
    const broken = head();
    assert.match(await invoke(['--publish'], 1), /fixture build failure|generated no page/);
    assert.equal(head(), broken);
    assert.match(post(), /修改后标题/);
  } finally {
    await new Promise((resolve) => fixture.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
