'use strict';

// Hexo merges menu arrays by index. Use the site's full menu for both navs.
hexo.extend.filter.register('before_generate', function () {
  this.theme.config.menu = this.config.theme_config.menu;
});
