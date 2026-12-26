import test from "node:test";
import assert from "node:assert/strict";
import {signatureFor,verifyStripeEvent,classifyEvent,stripeForm,isEntitled,safeCatalog,makeHandler} from "../supabase/functions/commerce/core.mjs";
const userId="11111111-1111-4111-8111-111111111111",orderId="22222222-2222-4222-8222-222222222222",requestId="33333333-3333-4333-8333-333333333333";
const secret="whsec_test_local_only", watchUrl="https://watch-example.pages.dev/", ts=Math.floor(Date.now()/1000);
const event={id:"evt_test1",type:"checkout.session.completed",livemode:false,data:{object:{id:"cs_test_session",mode:"payment",payment_status:"paid",amount_total:50,currency:"eur",metadata:{order_id:orderId},client_reference_id:orderId,payment_intent:"pi_test",livemode:false}}};
const sign=async(e,t=ts)=>{const raw=JSON.stringify(e);return {raw,header:"t="+t+",v1="+await signatureFor(raw,t,secret)};};
const cfg={watchUrl,liveMode:false,checkoutReady:true,webhookSecret:secret};
const paid={id:orderId,user_id:userId,episode_ids:["la-gouvernante-e02"],status:"paid",live_mode:false,amount:50,currency:"eur"};
const episode={id:"la-gouvernante-e02",title_fr:"Épisode 2",title_en:"Episode 2",published:true,private_key:"secret-video.mp4"};
const product={id:"episode-02",title_fr:"Episode 2",title_en:"Episode 2",price_cents:50,currency:"eur",episode_ids:[episode.id],active:true};
const db={orders:[],events:new Set(),revocations:new Set(),stripeForm:null,bindings:[]};
const deps={
 authenticate:async token=>token==="good-token"?{id:userId}:null,
 catalog:async()=>({episodes:[episode,{id:"unpublished",published:false}],products:[product]}),
 orders:async(id,mode)=>db.orders.filter(o=>o.user_id===id&&o.live_mode===mode),
 reserve:async(id,request,productId,mode)=>{assert.equal(id,userId);assert.equal(request,requestId);assert.equal(productId,product.id);assert.equal(mode,false);return{order:{...paid,status:"pending"},product};},
 checkout:async(order,form)=>{db.stripeForm=form;return {id:"cs_test_session",url:"https://checkout.stripe.com/c/pay/cs_test_session",livemode:false};},
 bindSession:async(order,sid)=>db.bindings.push([order.id,sid]),
 fulfill:async(args)=>{if(db.events.has(args.p_event))return;assert.equal(args.p_order,orderId);assert.equal(args.p_session,"cs_test_session");assert.equal(args.p_amount,50);db.events.add(args.p_event);db.orders=[{...paid,status:db.revocations.has(args.p_intent)?"revoked":"paid"}];},
 revoke:async(args)=>{if(db.events.has(args.p_event))return;db.events.add(args.p_event);db.revocations.add(args.p_intent);db.orders=db.orders.map(o=>({...o,status:"revoked"}));},
 signEpisode:async(id,ttl)=>{assert.equal(id,episode.id);assert.equal(ttl,300);return "https://project.supabase.co/storage/v1/object/sign/premium-films/private?token=sample";},
 log:()=>{}
};
const handler=makeHandler(deps,cfg);
const req=(route,body,auth=true,origin=watchUrl.slice(0,-1))=>new Request("https://project.supabase.co/functions/v1/commerce/"+route,{method:body===undefined?"GET":"POST",headers:{Origin:origin,...(auth?{Authorization:"Bearer good-token"}:{}),"Content-Type":"application/json"},...(body!==undefined?{body:JSON.stringify(body)}:{})});
const webhook=async(e)=>{const {raw,header}=await sign(e);return handler(new Request("https://project.supabase.co/functions/v1/commerce/webhook",{method:"POST",headers:{"Stripe-Signature":header},body:raw}));};
test("valid signed webhook, tampered body, expired timestamp and invalid HMAC",async()=>{
 const {raw,header}=await sign(event);
 assert.equal((await verifyStripeEvent(raw,header,secret,ts)).id,event.id);
 await assert.rejects(verifyStripeEvent(raw.replace('"amount_total":50','"amount_total":1'),header,secret,ts));
 await assert.rejects(verifyStripeEvent(raw,header,secret,ts+301));
 await assert.rejects(verifyStripeEvent(raw,"t="+ts+",v1="+"0".repeat(64),secret,ts));
});
test("requires paid status, valid metadata, matching payment environment",()=>{
 assert.equal(classifyEvent(event,false).kind,"paid");
 const unpaid=structuredClone(event);unpaid.data.object.payment_status="unpaid";assert.equal(classifyEvent(unpaid,false).kind,"ignored");
 assert.throws(()=>classifyEvent(event,true));
 const mismatch=structuredClone(event);mismatch.data.object.client_reference_id=userId;assert.throws(()=>classifyEvent(mismatch,false));
 const wrongCurrency=structuredClone(event);wrongCurrency.data.object.currency="usd";assert.throws(()=>classifyEvent(wrongCurrency,false));
});
test("server-defined Stripe amount and return URL; no client price",()=>{
 const f=stripeForm(paid,product,watchUrl);assert.equal(f.get("line_items[0][price_data][unit_amount]"),"50");assert.equal(f.get("line_items[0][price_data][currency]"),"eur");assert.equal(f.get("success_url"),watchUrl+"?checkout=returned");assert.equal(f.get("metadata[order_id]"),orderId);
});
test("catalog strips secret fields and unpublished episodes",()=>{
 const c=safeCatalog([episode,{id:"hidden",published:false}], [product],false,true);
 assert.equal(c.episodes.length,1);assert.equal(c.episodes[0].private_key,undefined);assert.equal(c.products.length,1);assert.equal(c.mode,"test");
});
test("entitlements scope by episode, paid status, live/test mode",()=>{
 assert.equal(isEntitled([paid],episode.id,false),true);assert.equal(isEntitled([paid],episode.id,true),false);
 assert.equal(isEntitled([{...paid,status:"revoked"}],episode.id,false),false);
 assert.equal(isEntitled([paid],"another",false),false);
});
test("public catalog is readable, unauthorized and cross-origin requests refused",async()=>{
 assert.equal((await handler(req("catalog",undefined,false))).status,200);
 assert.equal((await handler(req("access",{episode_id:episode.id},false))).status,401);
 assert.equal((await handler(req("catalog",undefined,false,"https://attacker.example"))).status,403);
 assert.equal((await handler(req("access",{episode_id:episode.id}))).status,403);
});
test("checkout ignores fake amount, user and redirect; test configuration fails closed",async()=>{
 const body={product_id:product.id,request_id:requestId,amount:1,currency:"usd",user_id:"attacker",success_url:"https://attacker.example"};
 const r=await handler(req("checkout",body));assert.equal(r.status,200);
 assert.equal(db.stripeForm.get("line_items[0][price_data][unit_amount]"),"50");assert.equal(db.stripeForm.get("success_url"),watchUrl+"?checkout=returned");
 assert.deepEqual(db.bindings,[[orderId,"cs_test_session"]]);
 assert.equal((await makeHandler(deps,{...cfg,checkoutReady:false})(req("checkout",body))).status,503);
});
test("signed payment grants access; duplicate and refund revoke it",async()=>{
 assert.equal((await webhook(event)).status,200);
 assert.equal((await webhook(event)).status,200);assert.equal(db.events.size,1);
 const r=await handler(req("access",{episode_id:episode.id}));assert.equal(r.status,200);assert.equal((await r.json()).expires_in,300);
 assert.deepEqual((await (await handler(req("purchases"))).json()).episodes,[episode.id]);
 const refund={id:"evt_refund1",type:"charge.refunded",livemode:false,data:{object:{payment_intent:"pi_test",amount_refunded:50}}};
 assert.equal((await webhook(refund)).status,200);assert.equal((await handler(req("access",{episode_id:episode.id}))).status,403);
 assert.deepEqual((await (await handler(req("purchases"))).json()).episodes,[]);
});
test("unpaid completion, bad signature and success query alone never grant access",async()=>{
 db.orders=[];const unpaid=structuredClone(event);unpaid.id="evt_unpaid";unpaid.data.object.payment_status="unpaid";
 assert.equal((await webhook(unpaid)).status,200);assert.equal(db.orders.length,0);
 const r=await handler(new Request("https://project.supabase.co/functions/v1/commerce/webhook",{method:"POST",body:JSON.stringify(event),headers:{"Stripe-Signature":"t="+ts+",v1=invalid"}}));assert.equal(r.status,400);
 assert.equal((await handler(req("access",{episode_id:episode.id,paid:true,session_id:"cs_test_session"}))).status,403);
});
test("out-of-order refund before fulfillment cannot restore entitlements",async()=>{
 const later=structuredClone(event);later.id="evt_late";
 assert.equal((await webhook(later)).status,200);
 assert.equal((await handler(req("access",{episode_id:episode.id}))).status,403);
});
