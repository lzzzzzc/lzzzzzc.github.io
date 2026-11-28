'use strict';

// Hexo merges menu arrays by index. Use the site's full menu for both navs.
hexo.extend.filter.register('before_generate', function () {
  this.theme.config.menu = this.config.theme_config.menu;
});

hexo.extend.filter.register('template_locals', function (locals) {
  const { page, config } = locals;
  if (page.__post) {
    const escape = this.extend.helper.get('escape_html');
    const author = escape(page.author || config.author);
    page.content = `<p class="text-sm text-text-chrome"><a rel="author" href="/about/">${author}</a></p>\n${page.content}`;
  }
  return locals;
});
