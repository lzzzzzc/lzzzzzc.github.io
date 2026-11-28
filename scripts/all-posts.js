'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');

hexo.extend.filter.register('before_generate', function () {
  const layout = readFileSync(join(this.base_dir, 'layouts', 'all-posts.njk'), 'utf8');
  this.theme.setView('all-posts.njk', layout);
});

hexo.extend.helper.register('uncategorized_posts', function () {
  return this.site.posts.filter(post => !post.categories.length).sort('-date');
});
