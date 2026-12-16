# 从思源发布到 Zhi’s Log

在思源文档标题上方添加文档标签 `blog`。Windows 登录且思源运行期间，`ZhisLog-SiyuanPublish` 每 10 分钟检查一次。首次同步会发布文章。以后修改标题、正文或附件，原网址和首次发布日期会保留。摘掉标签会暂停后续同步，重新打上标签即可继续。

## 预览

从思源的文档链接 `siyuan://blocks/...` 复制最后的文档 ID，在博客仓库运行以下命令。可以预览尚未加 `blog` 的文档。命令会打印本地 Markdown 路径、生成页面的路径和启动预览服务器的命令。

```powershell
node tools/siyuan-publish.mjs --dry-run --id <DOCUMENT_ID>
```

## 定时任务和日志

仓库依赖安装后，用当前 Windows 用户注册任务。`-NodePath` 可指定与 `.node-version` 一致的 Node 可执行文件。思源默认地址为 `http://127.0.0.1:6806`。如需改端口或启用 API Token，将 `SIYUAN_URL` 或 `SIYUAN_TOKEN` 设置在当前用户的环境中。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/siyuan-publish-task.ps1 -Install
schtasks.exe /Run /TN ZhisLog-SiyuanPublish
Get-Content -LiteralPath .siyuan-publish/publish.log -Tail 30
```

日志会记录跳过文章、构建结果和推送后的文章链接。推送成功后，GitHub Actions 负责构建及部署。缺少附件或遇到思源块引用、查询嵌入、数据库视图等内容时，脚本会保留该文章上一次发布的版本。

```powershell
node --test tools/siyuan-publish.test.mjs
```
