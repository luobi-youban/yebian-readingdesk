"""Build the Windows x64 executable from the checked-in application assets."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess

root = Path(__file__).resolve().parent
app = root / "app"
desktop = root / "desktop"
runtime = root / "webview2"
notices = root / "third-party"
out = root / "dist" / "页边阅读-1.0.9"
exe = out / "页边阅读.exe"
compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
libraries = ("Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll")
sources = ("ReaderWindow.cs", "TutorKeys.cs", "TutorGateway.cs", "DesktopChat.cs")

if not compiler.is_file():
    raise SystemExit("找不到 Windows 的 64 位 .NET Framework C# 编译器。")
for folder in (out / "runtime", out / "审查资料" / "应用源码"):
    folder.mkdir(parents=True, exist_ok=True)

assets = []
flags = [
    "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/debug-",
    "/utf8output", "/codepage:65001", "/warn:4", "/warnaserror+",
    f'/win32icon:"{desktop / "ReadingDesk.ico"}"',
    f'/win32manifest:"{desktop / "desktop.manifest"}"', f'/out:"{exe}"',
]
for name in ("System.Security.dll", "System.Net.Http.dll", "System.Windows.Forms.dll", "System.Drawing.dll"):
    flags.append(f"/reference:{name}")
for name in ("UIAutomationClient.dll", "UIAutomationTypes.dll", "WindowsBase.dll"):
    flags.append(f'/reference:"{compiler.parent / "WPF" / name}"')
for name in libraries:
    shutil.copyfile(runtime / name, out / "runtime" / name)
for name in libraries[:2]:
    flags.append(f'/reference:"{runtime / name}"')

review = out / "审查资料"
expected = json.loads((root / "asset-manifest.json").read_text(encoding="utf-8"))
paths = sorted((path for path in app.rglob("*") if path.is_file()), key=lambda path: path.as_posix())
for path in paths:
    name = path.relative_to(app).as_posix()
    assets.append({"resource": name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
    flags.append(f'/resource:"{path}",desk/{name}')
    if path.parent == app and path.suffix in (".mjs", ".css", ".html"):
        shutil.copyfile(path, review / "应用源码" / path.name)
if assets != sorted(expected, key=lambda entry: entry["resource"]):
    raise SystemExit("内嵌资源与 asset-manifest.json 不一致。请检查资源变更并更新清单。")
for name in sources:
    flags.append(f'"{desktop / name}"')
    shutil.copyfile(desktop / name, review / "应用源码" / name)
shutil.copyfile(desktop / "desktop.manifest", review / "应用源码" / "desktop.manifest")
shutil.copyfile(desktop / "desktop.config", exe.with_suffix(".exe.config"))
shutil.copyfile(root / "asset-manifest.json", review / "内嵌资源.json")
shutil.copyfile(runtime / "provenance.json", review / "微软组件来源.json")
shutil.copytree(notices, review / "许可", dirs_exist_ok=True)
shutil.copyfile(root / "LICENSE.md", out / "LICENSE.md")
shutil.copyfile(root / "使用说明.txt", out / "使用说明.txt")

response = out.parent / "compile.rsp"
response.write_text("\n".join(flags) + "\n", encoding="utf-8-sig")
subprocess.run([str(compiler), "@" + str(response)], check=True)
print(f"Built {exe} with {len(assets)} embedded resources.")
