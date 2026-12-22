# 映印 · 视频水印工具

面向 Windows x64 的 Tauri 2 桌面应用。界面使用 TypeScript、Vite、HTML Video 和 Canvas，视频由本地 FFmpeg 处理。

## 使用

导入视频后，在右侧调整设置。默认有一个示例文字水印，只做遮盖或压字幕时先删除它。

- 添加多个文字或图片水印，选择静态、横向、纵向、斜向或弹跳运动。静态水印可在画面上拖动。时段用秒表示，可添加多段，留空表示全程。
- 展开“去水印”，点击“在画面上框选”并拖动。重复操作可增加区域。通过下拉框逐个设置模糊、像素化、纯色块和时段。遮盖无法恢复原画面。
- 导入 UTF-8 SRT 或标准 ASS。字号、描边和垂直边距以 1080p 为基准。底部和顶部位置分别从对应边缘计算边距。ASS 默认保留原样式，取消勾选会提取纯文本对白并统一应用自定义样式。预览仅示意，复杂排版、特效和字体以导出为准。
- 新视频默认独立编辑，水印、遮盖和字幕为空。取消“仅此视频独立编辑”会丢弃独立设置并切换到共享方案，重新勾选会复制当前共享方案。批量导出按列表顺序处理，已存在的目标会跳过并标记失败。
- 在“预设管理”中保存、载入或删除水印组合（含图片和遮盖）及字幕样式（不含字幕文件）。数据存于 localStorage，大图片可能超限。导出 JSON 包含全部预设，导入合并时覆盖同类同名项。
- 导出 MP4 可选高质量、均衡（默认）、快速或自定义视频码率（kbps）。保留原分辨率，不强制改变帧率。依次尝试 NVENC、QSV、AMF、libx264，音频直接复制。建议使用偶数尺寸、WebView2 可播放的视频及 MP4 兼容音轨。

## 本地开发

安装 Node.js 22 和 npm，在项目根目录运行以下命令。

```sh
npm ci
npm run dev
```

打开 http://localhost:1420 预览。浏览器模式不支持视频导出。运行 `npm run build` 检查 TypeScript 并生成 dist。

桌面开发还需要 Rust stable（Windows x64 MSVC）、Visual Studio C++ 桌面开发工具、Windows SDK 和 WebView2。下载 [Gyan FFmpeg release essentials 静态包](https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip)，解压后将 bin/ffmpeg.exe 复制并重命名为 `src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe`。自备构建需支持 libx264、libass、subtitles、pixelize、boxblur、drawbox 和 overlay。

停止单独启动的 Vite，然后运行 `npm run tauri dev`。Tauri 通过 externalBin 打包 sidecar，Rust 后端组装参数并启动 FFmpeg。前端没有通用命令执行权限。

## Windows 打包

本地准备好上述桌面环境后执行 `npm run tauri build -- --bundles nsis`，安装包在 `src-tauri/target/release/bundle/nsis/`。

GitHub Actions 的 Build Windows 工作流支持手动运行、推送 main/master 或 v 开头的标签。工作流在 windows-latest 安装工具链、下载并检查 FFmpeg、构建 NSIS。成功后从运行页面的 Artifacts 下载 yingyin-windows-x64。仓库不包含 FFmpeg 二进制文件，发布前请核对所用构建的许可和再分发要求。
