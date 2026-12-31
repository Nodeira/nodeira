import {configureAvatar,sessions as deviceList} from "./ui.js";
// The web handle alone cannot authorize requests. Its second half is HttpOnly.
export function accounts(login) {
  const $ = id=>document.getElementById(id);
  const key = "nodeira-browser-session";
  let token,qr;
  const channel = new BroadcastChannel("nodeira-accounts");
  const requestId = crypto.randomUUID();
  const epochKey = key+"/generation";
  let generation, leaving = false;
  function rotate() {
    generation = crypto.randomUUID();
    localStorage.setItem(epochKey,generation);
  }
  // The HttpOnly cookie is shared by all tabs. Invalidate old workspaces
  // even when the handle was only kept for this browser session.
  window.addEventListener("storage",event=>{
    if (token && (event.key===epochKey || event.key===null) &&
        generation!==localStorage.getItem(epochKey)) {
      document.body.hidden = true;
      history.replaceState(null,"","/");
      location.reload();
    }
  });
  channel.onmessage = ({data})=>{
    if (data.ask && !leaving && token && !$("workspace").hidden && generation===localStorage.getItem(epochKey))
      channel.postMessage({reply:data.ask,handle:token,generation});
    if (data.reply===requestId && data.handle && !leaving && !token && $("workspace").hidden && !$("accountLogin").hidden &&
        data.generation===localStorage.getItem(epochKey) && !$("username").value)
      enter(data.handle,false).catch(err=>{ $("problem").textContent=err.message; });
  };
  const connect = location.hash==="#connect";
  const callback = new URLSearchParams(location.hash.slice(1)).get("signed");
  const approving = connect || (callback && sessionStorage.getItem("nodeira-approve")==="yes");
  if (connect || callback) history.replaceState(null,"",location.pathname+location.search);
  if (callback) sessionStorage.removeItem("nodeira-approve");
  const message = text=>{ $("accountMessage").textContent=text; };
  async function post(action,body={}) {
    const headers = {"Content-Type":"application/json"};
    if (token) headers.Authorization = "Bearer "+token;
    const res=await fetch("/v3/auth/"+action,{method:"POST",redirect:"error",cache:"no-store",
      headers,body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    if (res.status===429) throw Error("Too many attempts. Try again in a minute.");
    if (res.status===410) throw Error("Unknown or expired code. Start sign-in on your device again.");
    if (!res.ok) throw Error(action==="login"?"Sign-in failed. Check your username and password.":"Session unavailable. Sign in again.");
    return res;
  }
  let avatarVersion=0;
  async function saveAvatar(avatar){
    ++avatarVersion;
    const result=await (await post("avatar",{avatar})).json();
    ++avatarVersion;
    configureAvatar(result.avatar,saveAvatar);
    channel.postMessage({avatarChanged:true});
  }
  channel.addEventListener("message",({data})=>{
    if(data.avatarChanged&&token&&!leaving)sessions().catch(()=>{});
  });
  async function sessions() {
    const version=avatarVersion;
    const list=await (await post("sessions")).json();
    const current=list.find(item=>item.current);
    const username=current?.username;
    if(current&&avatarVersion===version)configureAvatar(current.avatar,saveAvatar);
    if(username){
      $("signedInAs").textContent="Signed in as "+username;
    }
    deviceList.set(list.map(device=>({...device,async revoke(){
      try { await post("revoke",{id:device.id}); await sessions(); }
      catch(err) { message(err.message); }
    }})));
  }
  function manage() {
    message("");
    $("sessions").showModal();
    sessions().catch(err=>message(err.message));
  }
  $("account").onclick=manage;
  $("exportAccount").onclick=async()=>{
    const button=$("exportAccount");
    button.disabled=true;
    message("Preparing your export…");
    try {
      const response=await fetch("/v3/export",{cache:"no-store",redirect:"error",headers:{Authorization:"Bearer "+token}});
      if(!response.ok || response.headers.get("Content-Type")!=="application/zip")
        throw Error("Export unavailable. Check your session and try again.");
      const blob=await response.blob();
      if(!blob.size || blob.size!==Number(response.headers.get("Content-Length")))
        throw Error("Incomplete export. Please retry.");
      const link=document.createElement("a");
      link.download="nodeira-account.zip";
      link.href=URL.createObjectURL(blob);
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
      message("Download started. Store this unencrypted ZIP privately.");
    } catch(err) { message(err.message); }
    finally { button.disabled=false; }
  };
  $("authorizeDevice").onsubmit=async event=>{
    event.preventDefault();
    try {
      await post("approve",{code:$("code").value});
      $("code").value="";
      message("Approved. Return to the app to finish signing in.");
      setTimeout(()=>sessions().catch(err=>message(err.message)),3500);
    } catch(err) { message(err.message); }
  };
  function clearQR(){
    if (qr) URL.revokeObjectURL(qr);
    $("phoneQR").hidden=true;
    $("phoneQR").removeAttribute("src");
  }
  $("showQR").onclick=async()=>{
    try {
      clearQR();
      const response=await post("qr");
      qr=URL.createObjectURL(await response.blob());
      $("phoneQR").src=qr;
      $("phoneQR").hidden=false;
      message("Scan in Nodeira on Android within ten minutes. Keep this code private.");
      await sessions();
    } catch(err) { message(err.message); }
  };
  $("sessions").onclose=()=>{clearQR(); if ($("workspace").hidden) location.reload();};
  $("switchAccount").onclick=()=>signOut(true);
  $("lock").onclick=()=>signOut(false);
  async function signOut(switching) {
    if(token) {
      leaving = true;
      localStorage.removeItem(key);
      rotate();
      try { await post("logout"); } catch { /* No persistent handle after offline lock. */ }
    }
    history.replaceState(null,"",switching && approving ? "/#connect" : "/");
    location.reload();
  }
  async function enter(handle,remember) {
    if (!/^web_[A-Za-z0-9]+$/.test(handle)) return;
    generation=localStorage.getItem(epochKey);
    token=handle;
    if (remember) localStorage.setItem(key,handle);
    if (approving) {
      try { await post("sessions"); }
      catch (err) { token=null; $("problem").textContent=err.message; return; }
      manage();
      return;
    }
    $("lock").textContent="Sign out";
    $("account").hidden=false;
    await login(handle);
    if (!$("workspace").hidden) sessions().catch(()=>{}); // Offline sessions can still open settings.
    else {
      $("account").hidden=true;
      $("lock").textContent="Lock";
      if ($("problem").textContent==="Device token rejected") localStorage.removeItem(key);
      token=null;
    }
  }
  $("accountLogin").onsubmit=async event=>{
    event.preventDefault();
    const button=event.currentTarget.querySelector("button");
    button.disabled=true;
    try {
      const response=await post("login",{username:$("username").value,password:$("password").value,remember:$("remember").checked});
      $("password").value="";
      const {token:handle}=await response.json();
      if (!$("remember").checked) localStorage.removeItem(key);
      rotate();
      await enter(handle,$("remember").checked);
    } catch (err) { $("problem").textContent=err.message; }
    finally { button.disabled=false; }
  };
  $("sso").onclick=()=>sessionStorage.setItem("nodeira-approve",approving?"yes":"no");
  if (approving) $("accountIntro").textContent="Sign in to authorize your Nodeira app, then enter the code shown on that device.";
  const auth = document.documentElement.dataset.auth;
  if (!auth) return;
  $("accountLogin").hidden=false;
  $("sso").hidden=auth!=="oidc";
  try {
    const saved=localStorage.getItem(key);
    if (callback) { localStorage.removeItem(key); rotate(); }
    if (callback || saved) enter(callback||saved,!callback).catch(err=>{ $("problem").textContent=err.message; });
    else channel.postMessage({ask:requestId});
  } catch { /* Local storage can be disabled. */ }
}
