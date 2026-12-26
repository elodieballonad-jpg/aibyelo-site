// Dependency-injected payment validation and request handlers (Deno or Node).
const enc = new TextEncoder();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const slug = /^[a-z0-9][a-z0-9-]{1,79}$/;
const stripeId = (value, prefix) => typeof value === "string" && value.startsWith(prefix) && /^[A-Za-z0-9_]+$/.test(value);
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function must(value, status = 400, message = "Invalid request") {
  if (!value) throw new HttpError(status, message);
}
function secureEqual(a,b) {
  if (typeof a !== "string" || !/^[0-9a-f]{64}$/.test(a) || a.length !== b.length) return false;
  let n = 0;
  for(let i=0;i<a.length;i++) n |= a.charCodeAt(i)^b.charCodeAt(i);
  return n === 0;
}
export async function signatureFor(raw, timestamp, secret) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(timestamp+"."+raw)));
  return Array.from(bytes, x=>x.toString(16).padStart(2,"0")).join("");
}
export async function verifyStripeEvent(raw, header, secret, now=Math.floor(Date.now()/1000)) {
  must(typeof secret === "string" && secret.startsWith("whsec_"), 503,"Webhook not configured");
  must(typeof header === "string" && header.length < 8192 && raw.length < 1000000);
  const parts=header.split(",").map(p=>p.trim().split("="));
  const timestamps=parts.filter(p=>p[0]==="t").map(p=>p[1]);
  must(timestamps.length===1 && /^\d+$/.test(timestamps[0]));
  const timestamp=Number(timestamps[0]);
  must(Number.isSafeInteger(timestamp)&&Math.abs(now-timestamp)<=300,400,"Expired signature");
  const expected=await signatureFor(raw,timestamp,secret);
  must(parts.filter(p=>p[0]==="v1").some(p=>secureEqual(p[1],expected)),400,"Invalid signature");
  let event;
  try { event=JSON.parse(raw); } catch { throw new HttpError(400,"Invalid event"); }
  must(stripeId(event?.id,"evt_") && typeof event.type==="string" && typeof event.livemode==="boolean" && event.data?.object);
  return event;
}
export function classifyEvent(event, liveMode) {
  must(event.livemode===liveMode,400,"Payment environment mismatch");
  const o=event.data.object;
  if (["checkout.session.completed","checkout.session.async_payment_succeeded"].includes(event.type)) {
    if (o.payment_status!=="paid") return {kind:"ignored"};
    must(o.mode==="payment" && o.currency==="eur" && Number.isSafeInteger(o.amount_total) && o.amount_total>=50 &&
      uuid.test(o.metadata?.order_id??"") && o.client_reference_id===o.metadata.order_id &&
      stripeId(o.id,liveMode?"cs_live_":"cs_test_") && stripeId(o.payment_intent,"pi_") &&
      o.livemode===liveMode,400,"Invalid payment fields");
    return {kind:"paid",args:{p_event:event.id,p_type:event.type,p_order:o.metadata.order_id,p_session:o.id,p_intent:o.payment_intent,p_amount:o.amount_total,p_currency:o.currency,p_live:liveMode}};
  }
  if (["charge.refunded","charge.dispute.created"].includes(event.type)) {
    if (event.type==="charge.refunded" && !(Number.isInteger(o.amount_refunded)&&o.amount_refunded>0)) return {kind:"ignored"};
    if (!stripeId(o.payment_intent,"pi_")) return {kind:"ignored"};
    return {kind:"revoked",args:{p_event:event.id,p_type:event.type,p_intent:o.payment_intent,p_live:liveMode}};
  }
  return {kind:"ignored"};
}
export function stripeForm(order, product, watchUrl) {
  must(uuid.test(order.id)&&Number.isSafeInteger(order.amount)&&order.amount>=50&&order.currency==="eur",500);
  const success=new URL(watchUrl), cancel=new URL(watchUrl);
  success.searchParams.set("checkout","returned");
  cancel.searchParams.set("checkout","cancelled");
  const label=String(product.title_fr+" / "+product.title_en).slice(0,120);
  return new URLSearchParams({
    mode:"payment", "line_items[0][price_data][currency]":order.currency,
    "line_items[0][price_data][product_data][name]":label,
    "line_items[0][price_data][unit_amount]":String(order.amount), "line_items[0][quantity]":"1",
    success_url:success.toString(),cancel_url:cancel.toString(), client_reference_id:order.id,
    "metadata[order_id]":order.id,"payment_intent_data[metadata][order_id]":order.id
  });
}
export function isEntitled(orders, episodeId, liveMode) {
  return Array.isArray(orders)&&orders.some(o=>o.status==="paid"&&o.live_mode===liveMode&&Array.isArray(o.episode_ids)&&o.episode_ids.includes(episodeId));
}
export function safeCatalog(episodes, products, liveMode, checkoutReady) {
  const available=new Set(episodes.filter(e=>e.published).map(e=>e.id));
  return {
    mode:liveMode?"live":"test", checkout_ready:checkoutReady,
    episodes:episodes.filter(e=>e.published).map(({id,title_fr,title_en,description_fr,description_en,duration_seconds,poster_url,preview_url,free_url,sort_order})=>({id,title_fr,title_en,description_fr,description_en,duration_seconds,poster_url,preview_url,free_url,sort_order})),
    products:products.filter(p=>p.active&&p.episode_ids?.length&&p.episode_ids.every(id=>available.has(id))).map(({id,title_fr,title_en,price_cents,currency,episode_ids})=>({id,title_fr,title_en,price_cents,currency,episode_ids}))
  };
}
export function makeHandler(deps, cfg) {
  const origin=new URL(cfg.watchUrl).origin;
  const mode=cfg.liveMode===true;
  const headers={"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Vary":"Origin"};
  const cors={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"GET,POST,OPTIONS"};
  const response=(body,status=200,allow=true)=>new Response(JSON.stringify(body),{status,headers:{...headers,...(allow?cors:{})}});
  return async (req)=>{
    const route=new URL(req.url).pathname.split("/").filter(Boolean).at(-1);
    try {
      const caller=req.headers.get("Origin");
      if(route==="webhook" && req.method==="POST") {
        must(Number(req.headers.get("content-length")||0)<1000000,413);
        const raw=await req.text();
        const event=await verifyStripeEvent(raw,req.headers.get("Stripe-Signature"),cfg.webhookSecret);
        const action=classifyEvent(event,mode);
        if (action.kind==="paid") await deps.fulfill(action.args);
        else if (action.kind==="revoked") await deps.revoke(action.args);
        return response({received:true},200,false);
      }
      must(!caller||caller===origin,403,"Origin refused");
      if(req.method==="OPTIONS") return new Response(null,{status:204,headers:cors});
      if(route==="catalog" && req.method==="GET") {
        const {episodes,products}=await deps.catalog();
        return response(safeCatalog(episodes,products,mode,cfg.checkoutReady===true));
      }
      must(["checkout","purchases","access"].includes(route),404,"Not found");
      const token=req.headers.get("Authorization")?.match(/^Bearer ([^ ]+)$/)?.[1];
      must(token,401,"Sign in required");
      const user=await deps.authenticate(token);
      must(user?.id&&uuid.test(user.id),401,"Sign in required");
      if(route==="purchases" && req.method==="GET") {
        const orders=await deps.orders(user.id,mode);
        return response({episodes:[...new Set(orders.filter(o=>o.status==="paid"&&o.live_mode===mode).flatMap(o=>o.episode_ids))]});
      }
      must(req.method==="POST",405);
      must(Number(req.headers.get("content-length")||0)<16000,413);
      let body;
      try { const raw=await req.text(); must(raw.length<16000,413); body=JSON.parse(raw); } catch(e) { if(e instanceof HttpError)throw e; throw new HttpError(400,"Invalid JSON"); }
      if(route==="access") {
        must(slug.test(body?.episode_id??""));
        const orders=await deps.orders(user.id,mode);
        must(isEntitled(orders,body.episode_id,mode),403,"Episode not purchased");
        const url=await deps.signEpisode(body.episode_id,300);
        must(typeof url==="string"&&url.startsWith("https://"),404,"Video unavailable");
        return response({url,expires_in:300});
      }
      if(route==="checkout") {
        must(cfg.checkoutReady===true,503,"Checkout not configured");
        must(slug.test(body?.product_id??"")&&uuid.test(body?.request_id??""));
        // Ignore any client-supplied amount, currency, user_id, URL, episode list or payment status.
        const {order,product}=await deps.reserve(user.id,body.request_id,body.product_id,mode);
        must(order.status==="pending",409,"Already processed");
        const session=await deps.checkout(order,stripeForm(order,product,cfg.watchUrl));
        must(stripeId(session.id,mode?"cs_live_":"cs_test_") && session.livemode===mode&&typeof session.url==="string"
          && new URL(session.url).origin==="https://checkout.stripe.com",502,"Invalid checkout");
        await deps.bindSession(order,session.id);
        return response({url:session.url});
      }
      throw new HttpError(405,"Method not allowed");
    } catch(e) {
      if(!(e instanceof HttpError)) deps.log?.("Commerce request failed",route);
      return response({error:e instanceof HttpError?e.message:"Service unavailable"},e instanceof HttpError?e.status:503,route!=="webhook");
    }
  };
}
