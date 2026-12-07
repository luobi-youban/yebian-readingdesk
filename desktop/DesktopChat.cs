using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Forms;

namespace ReadingDesk {
    internal static class DesktopChat {
        private const string Family = "OpenAI.Codex_2p2nqsd0c76g0";
        private const string AppId = Family+"!App";
        private const string Paste = "提问已复制。在 ChatGPT 桌面端的对话框按 Ctrl+V 即可粘贴。";
        [ComImport,Guid("2e941141-7f97-4756-ba1d-9decde894a3d"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IApplicationActivationManager {
            [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string app,
                [MarshalAs(UnmanagedType.LPWStr)] string arguments,uint options,out uint pid);
        }
        private delegate bool Visit(IntPtr window, IntPtr unused);
        [DllImport("user32.dll")] private static extern bool EnumWindows(Visit callback,IntPtr unused);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window,int cmd);
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
        [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
        [StructLayout(LayoutKind.Explicit,Size=40)] // Win64 INPUT union; the desktop build targets x64.
        private struct KeyboardInput {
            [FieldOffset(0)] public uint type;
            [FieldOffset(8)] public ushort key;
            [FieldOffset(12)] public uint flags;
            public KeyboardInput(ushort keyCode,bool up) : this() { type=1; key=keyCode; flags=up?2u:0u; }
        }
        [DllImport("user32.dll")] private static extern uint SendInput(uint count,KeyboardInput[] input,int size);
        [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window,uint cmd);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr window,StringBuilder value,int max);
        [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] private static extern int GetPackageFamilyName(IntPtr process,ref uint capacity,StringBuilder family);

        private static bool IsTarget(IntPtr window) {
            if (window == IntPtr.Zero || !IsWindowVisible(window) || GetWindow(window,4) != IntPtr.Zero) return false;
            var cls = new StringBuilder(80);
            if (GetClassName(window,cls,cls.Capacity) == 0 || cls.ToString() != "Chrome_WidgetWin_1") return false;
            uint pid; GetWindowThreadProcessId(window,out pid);
            var handle = OpenProcess(0x1000,false,pid);
            if (handle == IntPtr.Zero) return false;
            try {
                uint size = 128; var name = new StringBuilder((int)size);
                return GetPackageFamilyName(handle,ref size,name) == 0 && name.ToString() == Family;
            } finally { CloseHandle(handle); }
        }
        private static IntPtr FindWindow() {
            var found = IntPtr.Zero;
            EnumWindows(delegate(IntPtr w,IntPtr unused) {
                if (!IsTarget(w)) return true;
                found = w; return false;
            },IntPtr.Zero);
            return found;
        }
        private static bool Activate() {
            var cls = Type.GetTypeFromCLSID(new Guid("45ba127d-10a8-46ea-8ab7-56ea9078943c"));
            var manager = (IApplicationActivationManager)Activator.CreateInstance(cls);
            try { uint pid; return manager.ActivateApplication(AppId,null,0,out pid) >= 0; }
            finally { Marshal.ReleaseComObject(manager); }
        }
        private static bool Composer(AutomationElement edit) {
            var info = edit.Current;
            if (info.IsPassword || info.IsOffscreen || !info.IsEnabled || !info.IsKeyboardFocusable ||
                Array.IndexOf(info.ClassName.Split(' '),"ProseMirror") < 0) return false;
            for (var p = edit; p != null; p = TreeWalker.ControlViewWalker.GetParent(p)) {
                var c = p.Current;
                if (c.ClassName.Contains("group/thread-scroll-layout") || c.ClassName.Contains("group/thread-composer")) return true;
                if (c.ControlType == ControlType.Document) break;
            }
            // A new chat can show its composer before it has a thread layout.
            return info.Name == "和 Codex 一起工作" || info.Name == "Work with Codex" || info.Name == "Ask Codex";
        }
        private static bool EmptyComposer(AutomationElement edit,ValuePattern value) {
            string text = value.Current.Value;
            if (String.IsNullOrEmpty(text) || text == "\n" || text == "\r\n") return true;
            // Electron exposes CSS placeholder text as the editor's value, followed by a trailing break.
            // Require the empty ProseMirror structure as well as the localized accessible label.
            string label = edit.Current.Name;
            if (String.IsNullOrEmpty(label) || text.TrimEnd('\r','\n') != label) return false;
            var nodes = edit.FindAll(TreeScope.Descendants,Condition.TrueCondition);
            return nodes.Count == 2 && nodes[0].Current.ControlType == ControlType.Text &&
                nodes[0].Current.Name == label && nodes[1].Current.ClassName == "ProseMirror-trailingBreak";
        }
        private static string Fill(IntPtr target,string draft,uint clipboardVersion) {
            var root = AutomationElement.FromHandle(target);
            var fields = root.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Edit));
            AutomationElement editor = null;
            foreach (AutomationElement field in fields) if (Composer(field)) {
                if (editor != null) return Paste;
                editor = field;
            }
            object pattern;
            if (editor == null || !editor.TryGetCurrentPattern(ValuePattern.Pattern,out pattern)) return null;
            var value = (ValuePattern)pattern;
            if (value.Current.IsReadOnly) return Paste;
            if (!EmptyComposer(editor,value)) return "桌面端已有草稿。摘录已复制，可以在需要的位置按 Ctrl+V 追加。";
            if (GetForegroundWindow() != target || !IsTarget(target)) return Paste;
            editor.SetFocus();
            if (GetForegroundWindow() != target || !Automation.Compare(AutomationElement.FocusedElement,editor) ||
                !EmptyComposer(editor,value)) return Paste;
            // The Electron editor updates its document model on paste; SetValue alone may be discarded.
            foreach (int key in new int[] { 0x10,0x11,0x12,0x5B,0x5C }) if (GetAsyncKeyState(key)<0) return Paste;
            var paste = new KeyboardInput[] { new KeyboardInput(0x11,false),new KeyboardInput(0x56,false),
                new KeyboardInput(0x56,true),new KeyboardInput(0x11,true) };
            if (GetClipboardSequenceNumber()!=clipboardVersion || !Automation.Compare(AutomationElement.FocusedElement,editor) ||
                GetForegroundWindow()!=target || SendInput(4,paste,Marshal.SizeOf(typeof(KeyboardInput)))!=4) return Paste;
            var verify = Stopwatch.StartNew();
            do {
                Thread.Sleep(90);
                if (value.Current.Value.Replace("\r\n","\n").TrimEnd() == draft.Replace("\r\n","\n").TrimEnd())
                    return "提问已填入 ChatGPT 桌面端。修改后即可发送。";
            } while (verify.ElapsedMilliseconds<1500 && GetForegroundWindow()==target);
            return "摘录已复制。请核对桌面端草稿，需要时按 Ctrl+V 粘贴。";
        }
        internal static async Task<string> OpenAsync(string draft) {
            try { Clipboard.SetDataObject(draft,true,6,55); }
            catch (ExternalException) { return "剪贴板正忙，请再点一次「复制到桌面端」。"; }
            uint clipboardVersion = GetClipboardSequenceNumber();
            try {
                var target = FindWindow();
                if (target != IntPtr.Zero) {
                    if (IsIconic(target)) ShowWindowAsync(target,9);
                    if (!SetForegroundWindow(target) && !Activate()) return Paste;
                } else if (!Activate()) return "提问已复制。Windows 未能打开 ChatGPT 桌面端，请从开始菜单打开后粘贴。";
                return await Task.Run(delegate {
                    var watch = Stopwatch.StartNew(); bool seenFront = false;
                    while (watch.ElapsedMilliseconds < 8500) {
                        var front = GetForegroundWindow();
                        if ((target == IntPtr.Zero || target == front) && IsTarget(front)) {
                            target = front;
                            seenFront = true;
                            string result = Fill(front,draft,clipboardVersion); if (result != null) return result;
                        } else if (seenFront) break;
                        Thread.Sleep(220);
                    }
                    return Paste;
                });
            } catch { return Paste; }
        }
    }
}
