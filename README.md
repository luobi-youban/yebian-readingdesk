# 页边阅读

页边阅读是一款 Windows 英语阅读练习工具，支持导入试卷、分屏阅读与划词翻译、收藏生词和定向二刷。程序内有两篇原创示例，可以直接体验。

「落笔有伴」建议把试卷导入交给 AI 助手代为操作，尤其是扫描件或双栏 PDF。导入后可以核对篇目、题号和选项。

## 下载和运行

在 GitHub 的 Releases 下载 Windows x64 压缩包，完整解压后双击「页边阅读.exe」。需要 Windows 10/11 x64、.NET Framework 4.8 或更新版和 Microsoft Edge WebView2 Runtime 138 或更新版。示例卷、离线查词、收藏和复习无需 API 密钥。更完整的操作见[使用说明](使用说明.txt)。

## 从源码构建

在 Windows x64 上安装 Python 3.10 或更新版，下载本仓库源码，然后在仓库根目录运行 `python build.py`。脚本使用 Windows 自带的 .NET Framework C# 编译器和仓库中附带的 WebView2 SDK 运行库。程序输出在 `dist/页边阅读-1.0.9/`。运行程序时，仍需要上面列出的 Windows 运行环境。

`app/` 保存阅读界面，`desktop/` 保存桌面程序代码，`third-party/` 保存第三方组件来源和许可证。修改 `app/` 里的资源后，请相应更新 `asset-manifest.json` 中的 SHA-256。

## 开发与发布说明

本项目由「落笔有伴」提出需求、决定功能并参与试用。开发、修改、测试、打包和 GitHub 上传操作均由 OpenAI Codex 代为完成。部分 PDF 排版与翻译逻辑改编自 Vibe Reading，所用第三方组件沿用各自的许可证。

## 许可

页边阅读中由项目方授权的代码采用 Apache-2.0 加 Commons Clause v1.0。完整条款见 [LICENSE.md](LICENSE.md)。

Vibe Reading 改编函数、ECDICT 词库、PDF.js、OCR 组件及 WebView2 保留各自许可。详见[组件来源](third-party/组件来源.txt)及[许可目录](third-party/)。
