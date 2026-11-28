'use strict';

// The standard index generator emits no pages when there are no visible posts.
hexo.extend.generator.register('empty-home', function (locals) {
  if (locals.posts.filter(post => !post.hidden).length) return;

  return {
    path: 'index.html',
    layout: 'page',
    data: {
      __index: true,
      title: '第一篇笔记准备中',
      content: '<p><a href="/about/">关于</a></p>'
    }
  };
});
