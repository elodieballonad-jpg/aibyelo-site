(() => {
"use strict";
const $=id=>document.getElementById(id);
let lang=new URLSearchParams(location.search).get("lang")==="en"?"en":"fr";
const cfg=window.ELO_COMMERCE||{};
function publicKey(key){if(typeof key!=="string")return false;if(key.startsWith("sb_publishable_"))return true;try{const payload=JSON.parse(atob(key.split(".")[1].replace(/-/g,"+").replace(/_/g,"/")));return payload.role==="anon";}catch{return false;}}
const configured=/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(cfg.supabaseUrl||"")&&
  publicKey(cfg.publishableKey);
const base=configured?cfg.supabaseUrl.replace(/\/$/,""):"";
const storageKey="elo-commerce-session-v1";
let session=null,owned=new Set(),catalog=null,checkoutBusy=false,emailPending="",currentPlayer="",refreshing=null;
try {session=JSON.parse(sessionStorage.getItem(storageKey)||"null");} catch{}
const demo={mode:"test",checkout_ready:false,episodes:[{id:"la-gouvernante-e01",title_fr:"Épisode 1 — La porte du troisième étage",title_en:"Episode 1 — The Door on the Third Floor",description_fr:"Inès découvre la règle mystérieuse d’une villa de Dubaï.",description_en:"Inès discovers the mysterious rule of a Dubai villa.",duration_seconds:62,poster_url:"https://aibyelo.fr/assets/la-gouvernante-e01-poster.jpg",free_url:"https://aibyelo.fr/assets/la-gouvernante-e01.mp4"}],products:[]};
const tr=(a,b)=>lang==="fr"?a:b;
function text(id,a,b){$(id).textContent=tr(a,b);}
function notify(a,b){$("notice").textContent=tr(a,b);$("notice").hidden=false;}
function clearNotice(){$("notice").hidden=true;}
function saveSession(value){session=value?{access_token:value.access_token,refresh_token:value.refresh_token,expires_at:value.expires_at||Math.floor(Date.now()/1000)+Number(value.expires_in||3600),email:value.user?.email||session?.email||""}:null;try{if(session)sessionStorage.setItem(storageKey,JSON.stringify(session));else sessionStorage.removeItem(storageKey);}catch{}}
function safeMedia(value) {try{const u=new URL(value);return u.protocol==="https:"&&(u.hostname==="aibyelo.fr"||u.origin===base)?u.href:null;}catch{return null;}}
async function jsonFetch(url,options={}) {
  const response=await fetch(url,{...options,headers:{"Content-Type":"application/json",apikey:cfg.publishableKey,...options.headers}});
  let data;try{data=await response.json();}catch{data={};}
  if(!response.ok){const err=new Error("Request failed");err.status=response.status;throw err;}
  return data;
}
async function auth(path,body,token){return jsonFetch(base+"/auth/v1/"+path,{method:"POST",body:JSON.stringify(body),headers:token?{Authorization:"Bearer "+token}:{}});}
async function token(){
  if(!session)return null;
  if(session.expires_at>Date.now()/1000+60)return session.access_token;
  if(!refreshing){refreshing=auth("token?grant_type=refresh_token",{refresh_token:session.refresh_token}).then(v=>{saveSession(v);return session.access_token;}).catch(()=>{saveSession(null);owned.clear();renderUI();return null;}).finally(()=>refreshing=null);}
  return refreshing;
}
async function api(route,method="GET",body,privateRoute=false){
  if(!configured)throw new Error("Not configured");
  const access=privateRoute?await token():null;
  if(privateRoute&&!access){const err=new Error("Sign in");err.status=401;throw err;}
  return jsonFetch(base+"/functions/v1/commerce/"+route,{method,body:body===undefined?undefined:JSON.stringify(body),headers:access?{Authorization:"Bearer "+access}:{}});
}
function make(tag,cls,content){const el=document.createElement(tag);if(cls)el.className=cls;if(content!==undefined)el.textContent=content;return el;}
function button(label,fn,secondary=false){const el=make("button",secondary?"outline":"",label);el.type="button";el.addEventListener("click",fn);return el;}
function money(cents){return new Intl.NumberFormat(lang==="fr"?"fr-FR":"en-IE",{style:"currency",currency:"EUR"}).format(cents/100);}
function title(e){return e["title_"+lang]||e.title_fr||e.id;}
function openLogin(){if(!configured){notify("L’activation technique est en attente. Aucun paiement possible.","Technical setup is pending. Payments are unavailable.");return;} $("login").hidden=false;$("login").scrollIntoView({behavior:"smooth",block:"start"});if(!session)$("email").focus();}
function renderUI() {
  document.documentElement.lang=lang;
  $("language").textContent=lang==="fr"?"EN":"FR";$("language").setAttribute("aria-label",lang==="fr"?"English":"Français");
  $("studioLink").href=lang==="fr"?"https://aibyelo.fr/fr/studio/":"https://aibyelo.fr/studio/";
  $("privacy").href=lang==="fr"?"https://aibyelo.fr/fr/privacy/":"https://aibyelo.fr/privacy/";
  text("privacy","Confidentialité","Privacy");text("account","Mes achats","My purchases");text("headline","Les séries originales","Original series");
  text("intro","Découvrez la fiction AI by Elo. Regardez les extraits, puis débloquez les épisodes qui vous captivent.","Discover AI by Elo fiction. Watch previews, then unlock the episodes that captivate you.");
  text("loginTitle","Mes achats","My purchases");text("loginText","Connectez-vous avec un code envoyé à votre adresse e-mail.","Sign in with a code sent to your email address.");
  text("emailLabel","Adresse e-mail","Email address");text("sendCode","Recevoir un code","Send me a code");text("codeLabel","Code reçu par e-mail","Code from your email");
  text("verifyCode","Me connecter","Sign in");text("logout","Me déconnecter","Sign out");text("seriesDesc","Thriller psychologique · Dubaï","Psychological thriller · Dubai");
  text("offersTitle","Les offres","Offers");text("offerNote","Paiement unique, sans abonnement. Les épisodes inclus sont indiqués avant le paiement.","One-time payment, no subscription. Included episodes are listed before checkout.");text("closePlayer","Fermer","Close");text("foot","© AI by Elo · Fiction originale créée avec l’IA.","© AI by Elo · Original AI-generated fiction.");
  const c=catalog||demo;
  $("mode").textContent=!configured?tr("Configuration en attente — aucun paiement possible.","Setup pending — no payments available."):c.mode==="test"?tr("Mode test sécurisé — aucun débit réel.","Secure test mode — no real charge."):!c.checkout_ready?tr("Les paiements ne sont pas encore ouverts.","Payments are not open yet."):tr("Paiement sécurisé · sans abonnement.","Secure payment · no subscription.");
  $("emailForm").hidden=!!session;$("codeForm").hidden=!!session||!emailPending;$("signedIn").hidden=!session;
  $("accountStatus").textContent=session?tr("Connecté : ","Signed in: ")+(session.email||""):"";
  const list=$("catalog");list.replaceChildren();
  if(!c.episodes.length)list.append(make("p","",tr("Les épisodes arrivent bientôt.","Episodes coming soon.")));
  for(const e of c.episodes){
    const card=make("article","card");const poster=safeMedia(e.poster_url);
    if(poster){const img=make("img");img.src=poster;img.alt=title(e);img.loading="lazy";card.append(img);}
    card.append(make("p","eyebrow",e.free_url?tr("Découverte gratuite","Free discovery"):owned.has(e.id)?tr("Acheté","Purchased"):tr("Premium","Premium")),make("h3","",title(e)),make("p","",e["description_"+lang]||""),make("p","fine",Math.floor(e.duration_seconds/60)+" min "+String(e.duration_seconds%60).padStart(2,"0")+" s"));
    if(e.free_url&&safeMedia(e.free_url))card.append(button(tr("Regarder gratuitement","Watch free"),()=>playPublic(e,e.free_url)));
    else if(owned.has(e.id))card.append(button(tr("Regarder l’épisode","Watch episode"),()=>playPrivate(e)));
    else{
      if(safeMedia(e.preview_url))card.append(button(tr("Voir l’extrait","Watch preview"),()=>playPublic(e,e.preview_url),true));
      const offer=c.products.find(p=>p.episode_ids.length===1&&p.episode_ids[0]===e.id);
      if(offer){const b=button(tr("Débloquer · ","Unlock · ")+money(offer.price_cents),()=>checkout(offer));b.disabled=!c.checkout_ready||checkoutBusy;card.append(b);}
      else card.append(make("p","fine",tr("Non disponible à l’achat pour le moment.","Not currently available for purchase.")));
    }
    list.append(card);
  }
  const offers=$("offers");offers.replaceChildren();const packs=c.products.filter(p=>p.episode_ids.length>1);
  $("offersPanel").hidden=!packs.length;
  for(const p of packs){const card=make("article","card");card.append(make("h3","",title(p)),make("p","eyebrow",money(p.price_cents)));
    const ul=make("ul");for(const id of p.episode_ids){const e=c.episodes.find(x=>x.id===id);ul.append(make("li","",e?title(e):id));}card.append(ul);
    const b=button(tr("Acheter le pack","Buy bundle"),()=>checkout(p));b.disabled=!c.checkout_ready||checkoutBusy||p.episode_ids.every(id=>owned.has(id));card.append(b);offers.append(card);
  }
}
async function loadPurchases(){
  if(!session){owned.clear();renderUI();return;}
  try{const r=await api("purchases","GET",undefined,true);owned=new Set(r.episodes||[]);}catch(e){if(e.status===401){saveSession(null);owned.clear();}else notify("Impossible de récupérer les achats. Réessayez.","Could not retrieve purchases. Please retry.");}
  renderUI();
}
async function checkout(p){
  if(!session){openLogin();notify("Connectez-vous avant de payer afin de retrouver vos achats.","Sign in before paying so you can retrieve your purchases.");return;}
  if(checkoutBusy)return;checkoutBusy=true;renderUI();clearNotice();
  const k="elo-order-"+p.id;let requestId;
  try{requestId=sessionStorage.getItem(k)||crypto.randomUUID();sessionStorage.setItem(k,requestId);}catch{requestId=crypto.randomUUID();}
  try{
    const r=await api("checkout","POST",{product_id:p.id,request_id:requestId},true);
    const u=new URL(r.url);if(u.origin!=="https://checkout.stripe.com")throw new Error("Invalid checkout");
    location.assign(u.href);
  }catch(e){if(e.status===409){try{sessionStorage.removeItem(k);}catch{}}notify("Le paiement n’a pas été lancé. Réessayez ou vérifiez vos achats.","Checkout did not start. Retry or check your purchases.");}
  finally{checkoutBusy=false;renderUI();}
}
function player(e,url,privateMedia=false){const media=safeMedia(url);if(!media){notify("Vidéo indisponible.","Video unavailable.");return;}$("playerTitle").textContent=title(e);$("playerNote").textContent=privateMedia?tr("Accès personnel temporaire. En cas d’expiration, relancez la vidéo.","Temporary personal access. If it expires, reopen the video."):"";currentPlayer=e.id;$("player").src=media;$("playerPanel").hidden=false;$("playerPanel").scrollIntoView({behavior:"smooth"});$("player").play().catch(()=>{});}
function playPublic(e,url){clearNotice();player(e,url);}
async function playPrivate(e){clearNotice();try{const r=await api("access","POST",{episode_id:e.id},true);player(e,r.url,true);}catch(err){notify("Accès non disponible. Connectez-vous et vérifiez votre achat.","Access unavailable. Sign in and verify your purchase.");await loadPurchases();}}
function closePlayer(){const v=$("player");v.pause();v.removeAttribute("src");v.load();$("playerPanel").hidden=true;currentPlayer="";}
$("closePlayer").addEventListener("click",closePlayer);
$("player").addEventListener("error",()=>{if(currentPlayer)notify("Lecture interrompue. Fermez puis rouvrez la vidéo pour renouveler l’accès.","Playback interrupted. Close and reopen the video to refresh access.");});
$("language").addEventListener("click",()=>{lang=lang==="fr"?"en":"fr";const u=new URL(location.href);u.searchParams.set("lang",lang);history.replaceState(null,"",u);renderUI();});
$("account").addEventListener("click",()=>{openLogin();if(session)loadPurchases();});
$("emailForm").addEventListener("submit",async e=>{e.preventDefault();if(!configured)return;const b=$("sendCode");b.disabled=true;try{emailPending=$("email").value.trim();await auth("otp",{email:emailPending,create_user:true});$("codeForm").hidden=false;$("code").focus();notify("Si votre adresse est autorisée, un code vous est envoyé. Vérifiez vos courriers indésirables.","If your address is authorized, a code will be sent. Check spam.");}catch{emailPending="";notify("Impossible d’envoyer le code. Réessayez dans une minute.","Unable to send the code. Retry in a minute.");}finally{b.disabled=false;}});
$("codeForm").addEventListener("submit",async e=>{e.preventDefault();const b=$("verifyCode");b.disabled=true;try{const r=await auth("verify",{email:emailPending,token:$("code").value.trim(),type:"email"});if(!r.access_token||!r.refresh_token)throw new Error("Invalid session");saveSession(r);emailPending="";$("code").value="";$("email").value="";clearNotice();await loadPurchases();}catch{notify("Code incorrect ou expiré.","Incorrect or expired code.");}finally{b.disabled=false;}});
$("logout").addEventListener("click",async()=>{const t=await token();if(t)try{await auth("logout",{},t);}catch{}saveSession(null);owned.clear();closePlayer();renderUI();});
async function init(){
  renderUI();if(!configured)return;
  try{catalog=await api("catalog");renderUI();await loadPurchases();}
  catch{notify("Le catalogue est temporairement indisponible.","The catalog is temporarily unavailable.");return;}
  const state=new URL(location.href).searchParams.get("checkout");
  if(state==="returned"){
    const url=new URL(location.href);url.searchParams.delete("checkout");history.replaceState(null,"",url);
    try{for(let i=sessionStorage.length-1;i>=0;i--){const k=sessionStorage.key(i);if(k?.startsWith("elo-order-"))sessionStorage.removeItem(k);}}catch{}
    notify("Nous vérifions le paiement. L’accès apparaît après confirmation sécurisée.","We are verifying payment. Access appears after secure confirmation.");
    if(session)for(let i=0;i<4;i++){await new Promise(r=>setTimeout(r,2000));await loadPurchases();}
  }else if(state==="cancelled"){const url=new URL(location.href);url.searchParams.delete("checkout");history.replaceState(null,"",url);notify("Paiement annulé. Aucun épisode n’a été débloqué par ce retour.","Checkout cancelled. No episode was unlocked by this return.");}
}
init();
})();
