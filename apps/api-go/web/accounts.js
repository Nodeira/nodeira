import {settingsPage,configureAvatar,sessions as deviceList} from "./ui.js";
// The web handle alone cannot authorize requests. Its second half is HttpOnly.
export function accounts(login) {
  const $ = id=>document.getElementById(id);
  const key = "nodeira-browser-session";
  let token;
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
  const callback = new URLSearchParams(location.hash.slice(1)).get("signed");
  if (callback || location.hash==="#connect") history.replaceState(null,"",location.pathname+location.search);
  const message = text=>{ $("accountMessage").textContent=text; };
  async function post(action,body={}) {
    const headers = {"Content-Type":"application/json"};
    if (token) headers.Authorization = "Bearer "+token;
    const res=await fetch("/v3/auth/"+action,{method:"POST",redirect:"error",cache:"no-store",
      headers,body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    if (action==="setup" && !res.ok) {
      if (res.status===403) throw Error("Check the setup token and try again.");
      if (res.status===400) throw Error("Use a username starting with a letter or number and a separate password of 15 to 1024 bytes.");
      if (res.status===409 || res.status===404) {
        setupMode(false);
        throw Error("Setup is closed. Sign in with the existing account.");
      }
      if (res.status!==429) throw Error("Could not confirm setup. Reload before retrying.");
    }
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
    settingsPage.set("profile");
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
  $("switchAccount").onclick=()=>signOut(true);
  $("lock").onclick=()=>signOut(false);
  async function signOut(switching) {
    if(token) {
      leaving = true;
      localStorage.removeItem(key);
      rotate();
      try { await post("logout"); } catch { /* No persistent handle after offline lock. */ }
    }
    history.replaceState(null,"","/");
    location.reload();
  }
  async function enter(handle,remember) {
    if (!/^web_[A-Za-z0-9]+$/.test(handle)) return;
    generation=localStorage.getItem(epochKey);
    token=handle;
    if (remember) localStorage.setItem(key,handle);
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
  let settingUp=false;
  const intro=$("accountIntro").textContent;
  function setupMode(enabled) {
    settingUp=enabled;
    $("loginHeading").textContent=enabled?"Create your owner account":"Open your vaults";
    $("accountIntro").textContent=enabled?"Enter the setup token from your server administrator. Choose a username and a password of at least 15 characters.":intro;
    for (const id of ["setupToken","confirmPassword"]) {
      $(id+"Row").hidden=!enabled;
      $(id).required=enabled;
      $(id).disabled=!enabled;
      $(id).value="";
    }
    $("password").value="";
    $("password").autocomplete=enabled?"new-password":"current-password";
    $("password").minLength=enabled?15:0;
    $("accountLogin").querySelector("button").textContent=enabled?"Create account":"Sign in";
    $("sso").hidden=enabled||auth!=="oidc";
  }
  $("accountLogin").onsubmit=async event=>{
    event.preventDefault();
    const button=event.currentTarget.querySelector("button");
    button.disabled=true;
    try {
      $("problem").textContent="";
      const body={username:$("username").value,password:$("password").value,remember:$("remember").checked};
      if (settingUp) {
        if (body.password!==$("confirmPassword").value) throw Error("The passwords don’t match.");
        body.setupToken=$("setupToken").value.trim();
      }
      const response=await post(settingUp?"setup":"login",body);
      if (settingUp) setupMode(false);
      $("password").value="";
      const {token:handle}=await response.json();
      if (!$("remember").checked) localStorage.removeItem(key);
      rotate();
      await enter(handle,$("remember").checked);
    } catch (err) { $("problem").textContent=err.message; }
    finally { button.disabled=false; }
  };
  const auth = document.documentElement.dataset.auth;
  if (!auth) return;
  $("deviceLogin").hidden=true;
  $("accountLogin").hidden=false;
  $("sso").hidden=auth!=="oidc";
  try {
    const saved=localStorage.getItem(key);
    if (callback) { localStorage.removeItem(key); rotate(); }
    if (callback || saved) enter(callback||saved,!callback).catch(err=>{ $("problem").textContent=err.message; });
    else {
      channel.postMessage({ask:requestId});
      fetch("/v3/auth/options",{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(5000)})
        .then(res=>res.ok?res.json():null).then(options=>{
          if (options?.setup && !token && $("workspace").hidden) setupMode(true);
        }).catch(()=>{}); // Preserve normal sign-in and offline access.
    }
  } catch { /* Local storage can be disabled. */ }
}
