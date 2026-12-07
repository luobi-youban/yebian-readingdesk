using System;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

namespace ReadingDesk {
    internal sealed class TutorKeys {
        private readonly string directory;
        internal TutorKeys(string directory) { this.directory = directory; }
        internal static string Name(string provider) {
            if (provider == "deepseek") return "DeepSeek";
            if (provider == "openai") return "OpenAI";
            throw new ArgumentException("未知服务");
        }
        private string PathFor(string provider) { return Path.Combine(directory, Name(provider) + ".key"); }
        internal bool Exists(string provider) { return File.Exists(PathFor(provider)); }
        internal void Forget(string provider) { File.Delete(PathFor(provider)); }
        private static byte[] Entropy(string pass, byte[] salt, string provider) {
            var binding = Encoding.UTF8.GetBytes("Yebian-Tutor-v1/" + Name(provider));
            byte[] combined = new byte[salt.Length + binding.Length];
            salt.CopyTo(combined,0); binding.CopyTo(combined,salt.Length);
            using (var derive = new Rfc2898DeriveBytes(pass,combined,600000,HashAlgorithmName.SHA256)) return derive.GetBytes(32);
        }
        internal void Save(string provider,string pass,string token) {
            if (pass.Length < 10 || pass.Trim().Length < 10) throw new ArgumentException("解锁口令至少需要 10 个字符。");
            if (token.Length == 0 || token.Length > 512 || Array.Exists(token.ToCharArray(),c=>c<'!' || c>'~'))
                throw new ArgumentException("请输入有效的 API Key。");
            var salt = new byte[16]; using(var rng=RandomNumberGenerator.Create()) rng.GetBytes(salt);
            var clear=Encoding.ASCII.GetBytes(token); var entropy=Entropy(pass,salt,provider);
            string dest=PathFor(provider), temp=dest+"."+Guid.NewGuid().ToString("N")+".tmp";
            try {
                var blob=ProtectedData.Protect(clear,entropy,DataProtectionScope.CurrentUser);
                Directory.CreateDirectory(directory);
                using (var f=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                    f.WriteByte(1); f.Write(salt,0,salt.Length); f.Write(blob,0,blob.Length); f.Flush(true);
                }
                if(File.Exists(dest)) File.Replace(temp,dest,null); else File.Move(temp,dest);
            } finally { Array.Clear(clear,0,clear.Length); Array.Clear(entropy,0,entropy.Length); if(File.Exists(temp)) File.Delete(temp); }
        }
        internal byte[] Unlock(string provider,string pass) {
            var file=PathFor(provider);
            if(new FileInfo(file).Length>16384) throw new InvalidDataException();
            var bytes=File.ReadAllBytes(file);
            if(bytes.Length<18 || bytes[0]!=1) throw new InvalidDataException();
            var salt=new byte[16]; Array.Copy(bytes,1,salt,0,16);
            var blob=new byte[bytes.Length-17]; Array.Copy(bytes,17,blob,0,blob.Length);
            var entropy=Entropy(pass,salt,provider);
            try { return ProtectedData.Unprotect(blob,entropy,DataProtectionScope.CurrentUser); }
            finally { Array.Clear(entropy,0,entropy.Length); }
        }
        internal static bool Prompt(Form owner,string provider,bool saving,Action<string,string> accept,bool temporary=false) {
            using(var form=new Form { Text=Name(provider)+(saving?(temporary?" · 临时密钥":" · 加密保存密钥"):" · 解锁并发送本次讲题"),StartPosition=FormStartPosition.CenterParent,
                    FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false,ShowInTaskbar=false,AutoScaleMode=AutoScaleMode.Dpi,
                    ClientSize=new Size(410,saving?295:172) }) {
                var panel=new FlowLayoutPanel { Dock=DockStyle.Fill,Padding=new Padding(15),FlowDirection=FlowDirection.TopDown,WrapContents=false };
                form.Controls.Add(panel);
                Func<string,TextBox> field=label=>{
                    panel.Controls.Add(new Label{AutoSize=true,Text=label});
                    var box=new TextBox{Width=365,UseSystemPasswordChar=true,MaxLength=512};panel.Controls.Add(box);return box;
                };
                TextBox token=saving?field("新的 API Key（保存后不回显）"):null;
                var pass=temporary?null:field(saving?"设置独立解锁口令（至少 10 个字符）":"输入本地解锁口令，仅授权本次请求");
                var confirm=saving&&!temporary?field("再输入一次解锁口令"):null;
                panel.Controls.Add(new Label{AutoSize=true,Text=temporary?"临时密钥在关闭窗口后清除。":saving?"忘记口令时，可用新密钥重新设置。":"接收方："+Name(provider)+" 官方 API，可能产生费用。"});
                var row=new FlowLayoutPanel{AutoSize=true};panel.Controls.Add(row);
                var ok=new Button{AutoSize=true,Text=temporary?"本次使用":saving?"加密保存":"解锁并发送"};
                var cancel=new Button{Text="取消",DialogResult=DialogResult.Cancel};row.Controls.Add(ok);row.Controls.Add(cancel);
                form.AcceptButton=ok;form.CancelButton=cancel;
                ok.Click+=(s,e)=>{
                    try {
                        if(saving && !temporary && pass.Text!=confirm.Text) throw new ArgumentException("两次口令不一致。");
                        accept(temporary?"":pass.Text,saving?token.Text.Trim():null);form.DialogResult=DialogResult.OK;
                    } catch(ArgumentException ex){MessageBox.Show(form,ex.Message);}
                      catch(CryptographicException){MessageBox.Show(form,"口令不正确，或该密钥不属于当前 Windows 用户。");}
                      catch(Exception){MessageBox.Show(form,"无法读写本机密钥。可取消并重新配置。");}
                };
                return form.ShowDialog(owner)==DialogResult.OK;
            }
        }
    }
}
