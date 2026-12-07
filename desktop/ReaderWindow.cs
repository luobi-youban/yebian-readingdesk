using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("页边阅读")]
[assembly: AssemblyProduct("页边 · 英语阅读练习")]
[assembly: AssemblyDescription("本机试卷阅读、划词翻译和英语练习")]
[assembly: AssemblyVersion("1.0.9.0")]
[assembly: AssemblyFileVersion("1.0.9.0")]

namespace ReadingDesk {
    internal static class Program {
        internal const string WindowTitle = "页边 · 英语阅读练习";

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindow(string className, string windowName);
        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")]
        private static extern bool ShowWindowAsync(IntPtr window, int command);
        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr window);

        [STAThread]
        private static void Main() {
            bool primary;
            using (var gate = new Mutex(true, @"Local\ReadingDesk-0661E9E8-6CAC-416E-88AE-01EB4BAC61C8", out primary)) {
                if (!primary) {
                    var window = FindWindow(null, WindowTitle);
                    if (window != IntPtr.Zero) {
                        if (IsIconic(window)) ShowWindowAsync(window, 9);
                        SetForegroundWindow(window);
                    }
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                try { Application.Run(new ReaderWindow()); }
                catch (Exception err) {
                    MessageBox.Show("启动未完成。请确认已将整个压缩包解压到同一文件夹。\n\n" + err.Message,
                                    WindowTitle, MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
            }
        }
    }

    internal sealed class ReaderWindow : Form {
        private const string LocalHost = "readingdesk.example";
        private const string StartPage = "https://readingdesk.example/index.html";
        private const string Policy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; " +
            "style-src 'self'; img-src 'self'; font-src 'self'; worker-src 'self'; " +
            "connect-src 'self' https://api.mymemory.translated.net; " +
            "object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
        private readonly WebView2 reader;
        private readonly Label status;
        private bool closing;
        private readonly TutorGateway gateway;
        private bool openingChat;

        public ReaderWindow() {
            Text = Program.WindowTitle;
            gateway = new TutorGateway(this,Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"YebianReadingDesk","TutorKeys"));
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            var work = Screen.FromPoint(Cursor.Position).WorkingArea;
            MinimumSize = new Size(Math.Min(560, work.Width), Math.Min(420, work.Height));
            Size = new Size(Math.Min(1420, work.Width), Math.Min(970, work.Height));
            BackColor = Color.FromArgb(239, 242, 236);
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            reader = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor, Visible = false };
            status = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
                Font = new Font("Microsoft YaHei UI", 12f), ForeColor = Color.FromArgb(32, 76, 60),
                Padding = new Padding(22), Text = "正在打开阅读桌…" };
            Controls.Add(reader);
            Controls.Add(status);
        }

        protected override async void OnShown(EventArgs e) {
            base.OnShown(e);
            try {
                CoreWebView2Environment.SetLoaderDllFolderPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "runtime"));
                string installed = CoreWebView2Environment.GetAvailableBrowserVersionString();
                Version version;
                if (!Version.TryParse(installed.Split(' ')[0], out version) || version.Major < 138) {
                    throw new InvalidOperationException("请将 Microsoft Edge WebView2 Runtime 更新至 138 或更高版本后重新打开。");
                }
                string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                              "YebianReadingDesk", "WebView2");
                var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                if (closing) return;
                await reader.EnsureCoreWebView2Async(environment);
                if (closing) return;
                var core = reader.CoreWebView2;
                reader.AllowExternalDrop = false;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.IsWebMessageEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.AreDefaultScriptDialogsEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsPasswordAutosaveEnabled = false;
                core.Settings.IsGeneralAutofillEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.NewWindowRequested += (s, a) => { a.Handled = true; };
                core.DownloadStarting += (s, a) => { a.Cancel = true; };
                core.LaunchingExternalUriScheme += (s, a) => { a.Cancel = true; };
                core.PermissionRequested += (s, a) => { a.State = CoreWebView2PermissionState.Deny; };
                core.NavigationStarting += (s, a) => {
                    if (!String.Equals(a.Uri, StartPage, StringComparison.Ordinal)) a.Cancel = true;
                };
                core.FrameNavigationStarting += (s, a) => { a.Cancel = true; };
                core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
                core.WebResourceRequested += ServeResource;
                core.NavigationCompleted += (s, a) => {
                    if (closing || a.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
                    if (!a.IsSuccess) { ShowStatus("阅读桌加载失败，请关闭窗口后重新打开。\n" + a.WebErrorStatus); return; }
                    status.Visible = false;
                    reader.Visible = true;
                    reader.Focus();
                };
                core.ProcessFailed += (s, a) => {
                    if (!closing && (a.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                                     a.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited))
                        ShowStatus("阅读组件已退出。请关闭窗口，再次打开页边阅读。");
                };
                core.Navigate(StartPage);
            } catch (WebView2RuntimeNotFoundException) {
                ShowStatus("电脑缺少 Microsoft Edge WebView2 Runtime。请从微软官方 WebView2 下载页取得 Evergreen Runtime，再打开页边。\n完整地址见随包的《使用说明》。");
            } catch (Exception err) {
                if (!closing) ShowStatus("暂时无法打开阅读桌。请完整解压应用，确认本地用户数据目录可写，再重新打开。\n\n" + err.Message);
            }
        }

        private void ShowStatus(string message) {
            if (closing) return;
            reader.Visible = false;
            status.Text = message;
            status.Visible = true;
        }

        private static string MimeType(string path) {
            switch (Path.GetExtension(path)) {
                case ".html": return "text/html; charset=utf-8";
                case ".mjs": case ".js": return "text/javascript; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".json": return "application/json; charset=utf-8";
                case ".png": return "image/png";
                case ".wasm": return "application/wasm";
                default: return "application/octet-stream";
            }
        }

        private static bool IsServiceRequest(Uri url, string method) {
            if (url.Scheme != Uri.UriSchemeHttps || !url.IsDefaultPort || url.UserInfo.Length != 0) return false;
            if (url.Host == "api.mymemory.translated.net" && url.AbsolutePath == "/get")
                return method == "GET" || method == "OPTIONS";
            return false;
        }

        private void ServeResource(object sender, CoreWebView2WebResourceRequestedEventArgs args) {
            var env = reader.CoreWebView2.Environment;
            var request = args.Request;
            Uri url;
            if (Uri.TryCreate(request.Uri, UriKind.Absolute, out url)) {
                if (url.AbsoluteUri == "https://readingdesk.example/chat/draft") {
                    if (request.Method != "POST" || !request.Headers.Contains("X-ReadingDesk") ||
                        request.Headers.GetHeader("X-ReadingDesk") != "chat-draft-v1" ||
                        !request.Headers.Contains("Origin") || request.Headers.GetHeader("Origin") != "https://readingdesk.example") {
                        args.Response = env.CreateWebResourceResponse(null,403,"Forbidden","Content-Length: 0"); return;
                    }
                    using (var body = request.Content) {
                        if (body == null || body.Length == 0 || body.Length > 4000000) {
                            args.Response = env.CreateWebResourceResponse(null,413,"Invalid draft","Content-Length: 0"); return;
                        }
                        string draft;
                        using (var sr = new StreamReader(body,System.Text.Encoding.UTF8)) draft = sr.ReadToEnd();
                        if (openingChat) {
                            args.Response = env.CreateWebResourceResponse(null,409,"Busy","Content-Length: 0"); return;
                        }
                        var hold = args.GetDeferral(); openingChat = true;
                        BeginInvoke(new Action(async delegate {
                            try {
                                var message = await DesktopChat.OpenAsync(draft);
                                if (!closing) args.Response = env.CreateWebResourceResponse(
                                    new MemoryStream(System.Text.Encoding.UTF8.GetBytes(message)),200,"OK",
                                    "Content-Type: text/plain; charset=utf-8\r\nCache-Control: no-store");
                            } finally { openingChat = false; if (!closing) hold.Complete(); }
                        }));
                    }
                    return;
                }
                if (url.Scheme == Uri.UriSchemeHttps && url.Host == LocalHost && url.IsDefaultPort && url.UserInfo.Length == 0 && url.AbsolutePath.StartsWith("/tutor/",StringComparison.Ordinal)) {
                    gateway.Handle(env,args,url); return;
                }
                if (url.Scheme == Uri.UriSchemeHttps && url.Host == LocalHost && url.IsDefaultPort &&
                    url.UserInfo.Length == 0 && request.Method == "GET") {
                    // Only build-time resources can be addressed. No URL is ever used as a filesystem path.
                    var asset = Assembly.GetExecutingAssembly().GetManifestResourceStream("desk" + url.AbsolutePath);
                    if (asset == null) {
                        args.Response = env.CreateWebResourceResponse(null, 404, "Not Found", "Content-Length: 0");
                    } else {
                        string headers = "Content-Type: " + MimeType(url.AbsolutePath) + "\r\nContent-Length: " + asset.Length +
                            "\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff" +
                            "\r\nCross-Origin-Resource-Policy: same-origin\r\nContent-Security-Policy: " + Policy;
                        args.Response = env.CreateWebResourceResponse(asset, 200, "OK", headers);
                    }
                    return;
                }
                if (IsServiceRequest(url, request.Method)) return;
            }
            args.Response = env.CreateWebResourceResponse(null, 403, "Forbidden", "Content-Length: 0");
        }

        protected override void OnFormClosing(FormClosingEventArgs e) {
            closing = true;
            gateway.Dispose();
            base.OnFormClosing(e);
        }
    }
}
