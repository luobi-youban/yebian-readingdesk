using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace ReadingDesk {
    internal sealed class TutorGateway : IDisposable {
        private readonly Form owner;
        private readonly TutorKeys keys;
        private readonly Dictionary<string,byte[]> session=new Dictionary<string,byte[]>();
        private readonly HttpClient client;
        private CancellationTokenSource active;
        private string activeId;
        private bool inDialog;
        internal TutorGateway(Form owner,string folder){
            this.owner=owner;keys=new TutorKeys(folder);
            // Apply the OS TLS policy even when this window is loaded by a legacy CLR host.
            ServicePointManager.SecurityProtocol=SecurityProtocolType.SystemDefault;
            client=new HttpClient(new HttpClientHandler{AllowAutoRedirect=false,UseCookies=false,UseDefaultCredentials=false,CheckCertificateRevocationList=true});
            client.MaxResponseContentBufferSize=4*1024*1024;client.Timeout=TimeSpan.FromMinutes(4);
        }
        private string State(string id){return session.ContainsKey(id)?"session":keys.Exists(id)?"saved":"none";}
        private void DropSession(string id){byte[] bytes;if(session.TryGetValue(id,out bytes)){Array.Clear(bytes,0,bytes.Length);session.Remove(id);}}
        private static void Reply(CoreWebView2Environment env,CoreWebView2WebResourceRequestedEventArgs args,int code,string body){
            args.Response=env.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(body)),code,code==200?"OK":"Error",
                "Content-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin");
        }
        internal void Handle(CoreWebView2Environment env,CoreWebView2WebResourceRequestedEventArgs args,Uri uri) {
            var req=args.Request;string[] parts=uri.AbsolutePath.Split('/');
            if(parts.Length!=4 || (parts[2]!="deepseek"&&parts[2]!="openai") || uri.Query!="" || req.Method!="POST" ||
               !req.Headers.Contains("X-ReadingDesk") || req.Headers.GetHeader("X-ReadingDesk")!="tutor-v1" ||
               !req.Headers.Contains("Origin") || req.Headers.GetHeader("Origin")!="https://readingdesk.example"){
                Reply(env,args,403,"");return;
            }
            string id=parts[2],cmd=parts[3];
            if(cmd=="state"){Reply(env,args,200,State(id));return;}
            string tag=req.Headers.Contains("X-Request-Id")?req.Headers.GetHeader("X-Request-Id"):"";
            if(cmd=="cancel"){if(active!=null && tag==activeId)active.Cancel();Reply(env,args,200,"");return;}
            if(inDialog || active!=null){Reply(env,args,409,"已有讲题请求正在处理。");return;}
            if(cmd!="save" && cmd!="forget" && cmd!="session" && cmd!="send"){Reply(env,args,404,"");return;}
            var hold=args.GetDeferral();inDialog=true;
            owner.BeginInvoke(new Action(async ()=>{
                byte[] token=null;
                try {
                    string name=TutorKeys.Name(id);
                    if(cmd=="forget"){
                        if(MessageBox.Show(owner,"从这台电脑移除 "+name+" 的密钥？","移除密钥",MessageBoxButtons.OKCancel)==DialogResult.OK){
                            if(keys.Exists(id))keys.Forget(id);DropSession(id);
                        }
                    } else if(cmd=="save"||cmd=="session"){
                        if(cmd=="session" && keys.Exists(id)){Reply(env,args,409,"请先移除已保存的密钥。");return;}
                        TutorKeys.Prompt(owner,id,true,(pass,key)=>{
                            if(cmd=="save"){keys.Save(id,pass,key);DropSession(id);}
                            else {if(key.Length==0||key.Length>512||Array.Exists(key.ToCharArray(),c=>c<'!'||c>'~'))throw new ArgumentException("请输入有效的 API Key。");
                                DropSession(id);session[id]=Encoding.ASCII.GetBytes(key);}
                        },cmd=="session");
                    } else {
                        Guid guid;
                        if(!Guid.TryParseExact(tag,"D",out guid)){Reply(env,args,400,"无效的请求。");return;}
                        using(var input=req.Content){
                            if(input==null || input.Length>800000){Reply(env,args,413,"提问太长，请缩小范围。");return;}
                            string body;using(var sr=new StreamReader(input,Encoding.UTF8)) body=sr.ReadToEnd();
                            active=new CancellationTokenSource();activeId=tag;
                            if(session.ContainsKey(id)){
                                if(MessageBox.Show(owner,"将当前提问发送到 "+name+" 官方 API？可能产生费用。","确认本次讲题",MessageBoxButtons.OKCancel)==DialogResult.OK)
                                    token=(byte[])session[id].Clone();
                            } else if(keys.Exists(id)){
                                TutorKeys.Prompt(owner,id,false,(pass,key)=>token=keys.Unlock(id,pass));
                            }
                            else {Reply(env,args,409,"当前没有可用密钥。请在设置里为 "+name+" 配置密钥。");return;}
                            if(token==null){Reply(env,args,409,"已取消本次发送。需要讲解时，请重新点击发送并在弹窗中确认。");return;}
                            if(active.IsCancellationRequested){Reply(env,args,409,"等待授权期间已停止，本次提问没有发出。");return;}
                            string url=id=="deepseek"?"https://api.deepseek.com/chat/completions":"https://api.openai.com/v1/chat/completions";
                            using(var msg=new HttpRequestMessage(HttpMethod.Post,url)){
                                msg.Headers.Authorization=new AuthenticationHeaderValue("Bearer",Encoding.ASCII.GetString(token));
                                msg.Content=new StringContent(body,Encoding.UTF8,"application/json");
                                using(var response=await client.SendAsync(msg,active.Token)){
                                    Reply(env,args,(int)response.StatusCode,response.IsSuccessStatusCode?await response.Content.ReadAsStringAsync():
                                        name+" 官方接口返回 HTTP "+(int)response.StatusCode+"。");return;
                                }
                            }
                        }
                    }
                    Reply(env,args,200,State(id));
                } catch(OperationCanceledException){if(!owner.IsDisposed)Reply(env,args,408,active!=null && active.IsCancellationRequested?"已停止等待回复。":"等待服务商回复超过四分钟。可缩小到本题再试。");}
                  catch(HttpRequestException ex){
                      var root=ex.GetBaseException();string detail="网络连接未完成，请检查网络或系统代理。";
                      for(Exception cause=ex;cause!=null;cause=cause.InnerException){
                          var web=cause as WebException;if(web==null)continue;
                          if(web.Status==WebExceptionStatus.SecureChannelFailure || web.Status==WebExceptionStatus.TrustFailure)
                              detail="HTTPS 安全连接失败，请检查系统时间、代理与证书信任设置。";
                          else if(web.Status==WebExceptionStatus.NameResolutionFailure || web.Status==WebExceptionStatus.ProxyNameResolutionFailure)
                              detail="域名解析失败，请检查网络或代理地址。";
                      }
                      if(root is System.Security.Authentication.AuthenticationException)detail="HTTPS 证书或安全握手验证失败。";
                      if(!owner.IsDisposed)Reply(env,args,502,detail);
                  }
                  catch(Exception){if(!owner.IsDisposed)Reply(env,args,500,"桌面程序处理请求失败，请关闭窗口后重试。");}
                finally {if(token!=null)Array.Clear(token,0,token.Length);if(active!=null){active.Dispose();active=null;}activeId=null;inDialog=false;if(!owner.IsDisposed)hold.Complete();}
            }));
        }
        public void Dispose(){if(active!=null)active.Cancel();foreach(var v in session.Values)Array.Clear(v,0,v.Length);session.Clear();client.Dispose();}
    }
}
