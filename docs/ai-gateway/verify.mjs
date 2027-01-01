// Run from a repository checkout with Node 20+. No network or application dependencies.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const paths = (dir) => readdirSync(join(root, dir), { recursive: true }).map((p) => p.split(sep).join('/'));
const catalog = read('references/screens.js').trim();
const shots = JSON.parse(catalog.slice(catalog.indexOf('['), catalog.lastIndexOf(']') + 1));
const ids = new Set();
const positions = new Set();
const groups = new Set(['featured', 'all']);
const files = new Set();
const sitemap = new Set();

for (const item of shots) {
  const { id, name, file, group, url, cell, w, h } = item;
  assert(id && name && group && !ids.has(id), '无效或重复的截图编号 ' + id);
  ids.add(id);
  groups.add(group);
  assert.match(file, /^[a-z]+\/[a-z0-9]+\.(?:webp|jpg)$/);
  assert(statSync(join(root, 'references', file)).size > 0, file);
  files.add(file);
  const position = file + '#' + cell;
  assert(!positions.has(position), '重复占用图片位置 ' + position);
  positions.add(position);
  if (file.startsWith('sheets/')) {
    assert(Number.isInteger(cell) && cell >= 0 && cell < 16 && w === 864 && h === 576, id);
  } else {
    assert(cell === undefined && w > 0 && h > 0, id);
  }

  if (group === 'console' || group === 'loading') {
    assert(file.startsWith('console/') && url === '' && !item.via, '工作区截图不应包含来源地址 ' + id);
  } else {
    assert(!file.startsWith('console/'), id);
    assert.equal(new URL(url).origin, group === 'current' ? 'https://takoapi.com' : 'https://beatapi.io', id);
  }
  if (['pages', 'apis', 'docs', 'blog'].includes(group)) {
    assert(!sitemap.has(url) && !item.status && !item.via, id);
    sitemap.add(url);
  }
}
assert.equal(sitemap.size, 1152, '站点地图快照与清单不一致');
assert.equal(ids.size, 1970, '图册总数与本次快照不一致');
const images = paths('references').filter((p) => /\.(jpg|webp|jpeg|png)$/i.test(p));
assert.deepEqual(new Set(images), files, '存在未登记的图片或缺失的截图文件');

const previewIndex = read('previews/README.md');
const previews = paths('previews').filter((p) => /^(390|1440)-/.test(p) && p !== '1440-refindex.webp');
for (const file of previews) {
  assert(previewIndex.includes('](' + file + ')'), '未登记的原型预览 ' + file);
  const pair = file.startsWith('390-') ? file.replace('390-', '1440-') : file.replace('1440-', '390-');
  assert(previews.includes(pair), '缺少对应视口 ' + pair);
}

const built = paths('implementation').filter((p) => p.endsWith('.webp'));
const inventory = new Set([...read('06-implementation.md').matchAll(/\]\(implementation\/([^)]+\.webp)\)/g)]
  .map((m) => m[1]));
assert.deepEqual(new Set(built), inventory, '检查工程实拍文件及手册中的清单');
assert.equal(built.length, 52, '检查本次实拍的 26 组视口');
for (const file of built) {
  assert.match(file, /^(390|1440)-[a-z-]+\.webp$/);
  const pair = file.replace(/^(390|1440)/, (w) => w === '390' ? '1440' : '390');
  assert(inventory.has(pair), '缺少实拍对应视口 ' + pair);
  assert(statSync(join(root, 'implementation', file)).size > 0, file);
}

let links = 0;
const docs = paths('.').filter((p) => p.endsWith('.md'));
for (const path of docs) {
  const markdown = read(path).replace(/```[\s\S]*?```/g, '');
  // This design uses inline Markdown links with URL-encoded paths.
  for (const [, href] of markdown.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:[a-z]+:|#)/i.test(href)) continue;
    const [location, fragment] = href.split('#');
    const absolute = resolve(root, dirname(path), decodeURIComponent(location));
    assert(existsSync(absolute), path + ' → ' + href);
    if (absolute === join(root, 'references/index.html') && fragment) {
      assert(ids.has(fragment) || groups.has(fragment), path + ' → ' + href);
    }
    links++;
  }
}

const routes = paths('../../src/app').filter((p) => /^(?:.*\/)?(?:page\.tsx|route\.ts)$/.test(p));
const listedRoutes = (path) => [...read(path).matchAll(/\]\(\.\.\/\.\.\/src\/app\/([^)]*?(?:page\.tsx|route\.ts))\)/g)].map((match) =>
  decodeURIComponent(match[1])
);
const snapshot = listedRoutes('03a-routes.md');
const added = listedRoutes('06-implementation.md');
assert.equal(snapshot.length, 96, '基线路由应单独保留');
assert.equal(snapshot.filter(p=>p.endsWith('page.tsx')).length, 32);
assert.equal(added.length, 17, '核对新增路由及对应文档');
assert.equal(new Set([...snapshot, ...added]).size, snapshot.length+added.length, '有重复的路由登记');
assert.deepEqual([...snapshot,...added].sort(), routes.sort(), '当前路由已变化，请对照迁移清单复核差异');
console.log('图册 %d 个画面，%d 个文件，%d 个站点地图 URL', ids.size, files.size, sitemap.size);
console.log('原型 %d 组，实拍 %d 组，%d 个本地链接，%d 条路由', previews.length / 2, built.length / 2, links, routes.length);
