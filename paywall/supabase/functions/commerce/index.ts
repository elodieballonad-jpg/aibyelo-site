// Supabase Edge Function. Configure secrets in the provider console, never in Git.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { makeHandler, HttpError } from "./core.mjs";
const required = (name: string) => {
  const value=Deno.env.get(name); if(!value) throw new Error("Missing "+name); return value;
};
const url=required("SUPABASE_URL");
const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
  JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")??"{}").default;
if(!serviceKey) throw new Error("Missing service key");
const admin=createClient(url,serviceKey,{auth:{autoRefreshToken:false,persistSession:false}});
const watchUrl=required("WATCH_URL");
const liveMode=Deno.env.get("PAYMENT_MODE")==="live";
const key=Deno.env.get("STRIPE_SECRET_KEY")??"";
const webhookSecret=Deno.env.get("STRIPE_WEBHOOK_SECRET")??"";
const checkoutReady=webhookSecret.startsWith("whsec_")&&(
  (!liveMode&&key.startsWith("sk_test_"))||
  (liveMode&&key.startsWith("sk_live_")&&Deno.env.get("LIVE_SALES_ENABLED")==="YES")
);
const unwrap=({data,error}:any)=>{if(error)throw new Error("Database or storage operation failed");return data;};
const first=(data:any)=>Array.isArray(data)?data[0]:data;

const deps={
  log:console.warn,
  async authenticate(token:string) {
    const {data,error}=await admin.auth.getUser(token);
    return error?null:data.user;
  },
  async catalog(){
    const [episodes,products]=await Promise.all([
      admin.from("episodes").select("id,title_fr,title_en,description_fr,description_en,duration_seconds,poster_url,preview_url,free_url,published,sort_order").eq("published",true).order("sort_order"),
      admin.from("products").select("id,title_fr,title_en,price_cents,currency,episode_ids,active").eq("active",true)
    ]);
    return {episodes:unwrap(episodes),products:unwrap(products)};
  },
  async orders(user:string,mode:boolean) {
    return unwrap(await admin.from("commerce_orders").select("status,episode_ids,live_mode").eq("user_id",user).eq("live_mode",mode).eq("status","paid"));
  },
  async reserve(user:string,request:string,productId:string,mode:boolean){
    const r=await admin.rpc("reserve_commerce_order",{p_user:user,p_request:request,p_product:productId,p_live:mode});
    if(r.error){
      if(r.error.message?.includes("rate limit")) throw new HttpError(429,"Too many attempts; retry later");
      if(r.error.message?.includes("already purchased")) throw new HttpError(409,"Already purchased");
      if(/unavailable (product|media)|request mismatch/.test(r.error.message??""))throw new HttpError(409,"Product unavailable");
      throw new Error("Database operation failed");
    }
    const order=first(r.data);
    const product=unwrap(await admin.from("products").select("title_fr,title_en").eq("id",order.product_id).single());
    return {order,product};
  },
  async checkout(order:any,form:URLSearchParams){
    if(order.stripe_session_id){
      const existing=await fetch("https://api.stripe.com/v1/checkout/sessions/"+encodeURIComponent(order.stripe_session_id),{headers:{Authorization:"Bearer "+key}});
      if(!existing.ok)throw new Error("Stripe unavailable");
      const session=await existing.json();
      if(session.status==="open")return session;
      throw new HttpError(409,"Checkout closed; start a new request");
    }
    const response=await fetch("https://api.stripe.com/v1/checkout/sessions",{
      method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/x-www-form-urlencoded","Idempotency-Key":"aibyelo-order-"+order.id},body:form
    });
    if(!response.ok)throw new Error("Stripe unavailable");
    return response.json();
  },
  async bindSession(order:any,sessionId:string){
    if(order.stripe_session_id&&order.stripe_session_id!==sessionId)throw new Error("Session mismatch");
    const r=await admin.from("commerce_orders").update({stripe_session_id:sessionId}).eq("id",order.id)
      .or("stripe_session_id.is.null,stripe_session_id.eq."+sessionId).select("id").single();
    unwrap(r);
  },
  async fulfill(args:any){ unwrap(await admin.rpc("fulfill_commerce_order",args)); },
  async revoke(args:any){ unwrap(await admin.rpc("revoke_commerce_order",args)); },
  async signEpisode(id:string,ttl:number){
    const episode=unwrap(await admin.from("episodes").select("private_key").eq("id",id).eq("published",true).single());
    if(!episode.private_key)throw new HttpError(404,"Video unavailable");
    return unwrap(await admin.storage.from("premium-films").createSignedUrl(episode.private_key,ttl)).signedUrl;
  }
};
Deno.serve(makeHandler(deps,{watchUrl,liveMode,webhookSecret,checkoutReady}));
