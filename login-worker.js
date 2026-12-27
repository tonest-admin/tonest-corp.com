import { config } from "./workers/web-auth/identity.js";
import { authorize, denied, limitedJson, sameSite, sessions, throttle } from "./workers/web-auth/session.js";
import { gateway } from "./workers/web-auth/gateway.js";
import { WEB, harden, nativePage, nativeTicket, serveHtml } from "./workers/web-auth/pages.js";
export { TonestWebStore } from "./workers/web-auth/store.js";

const ALLOWED_ORIGINS = new Set([
  "https://tonest-corp.com",
  "https://www.tonest-corp.com"
]);

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";

  return {
    "Access-Control-Allow-Origin":
      ALLOWED_ORIGINS.has(origin)
        ? origin
        : "https://tonest-corp.com",
    "Access-Control-Allow-Methods":
      "GET,POST,OPTIONS,HEAD",
    "Access-Control-Allow-Headers":
      "Content-Type,Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function isAllowedOrigin(request) {
  const origin = request.headers.get("Origin");
  return !origin || ALLOWED_ORIGINS.has(origin);
}

function json(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(request),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function cleanText(value, maxLength) {
  return String(value || "").trim().slice(0, maxLength);
}

function mapSignupError(payload, status) {
  const code = String(
    payload?.code ||
    payload?.error_code ||
    ""
  ).toLowerCase();

  const message = String(
    payload?.msg ||
    payload?.message ||
    payload?.error_description ||
    ""
  );

  if (
    code.includes("user_already_exists") ||
    /already registered|already exists/i.test(message)
  ) {
    return "이미 가입된 이메일입니다.";
  }

  if (
    /password/i.test(message) &&
    /weak|short|least/i.test(message)
  ) {
    return "비밀번호 조건을 확인해주세요.";
  }

  if (status === 429) {
    return "가입 요청이 너무 많습니다. 잠시 후 다시 시도해주세요.";
  }

  return "회원가입 처리 중 오류가 발생했습니다.";
}

async function handleAuthConfig(request, env) {
  const {url:supabaseUrl,key:supabaseKey}=config(env);

  return json(request, {
    ok: true,
    supabaseUrl,
    supabaseKey
  });
}

async function handleSignup(request, env) {
  if (!sameSite(request)) {
    return json(
      request,
      {
        ok: false,
        message: "허용되지 않은 요청입니다."
      },
      403
    );
  }

  const {url:supabaseUrl,key:supabaseKey}=config(env);

  const body=await limitedJson(request);
  if(!body)return denied(400);
  const displayName = cleanText(body?.display_name, 50);
  const email = normalizeEmail(body?.email);
  const password = String(body?.password || "");

  if (!displayName) {
    return json(
      request,
      {
        ok: false,
        message: "이름을 입력해주세요."
      },
      400
    );
  }

  if (
    !email ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return json(
      request,
      {
        ok: false,
        message: "올바른 이메일 주소를 입력해주세요."
      },
      400
    );
  }

  if (password.length < 8) {
    return json(
      request,
      {
        ok: false,
        message: "비밀번호는 8자 이상 입력해주세요."
      },
      400
    );
  }

  const redirectTo =
    "https://tonest-corp.com/signup?verified=1";

  const signupUrl =
    supabaseUrl.replace(/\/+$/, "") +
    "/auth/v1/signup?redirect_to=" +
    encodeURIComponent(redirectTo);

  const rate=await throttle(request,env,"signup");
  if(rate.error)return rate.error;
  const signupResponse = await fetch(signupUrl, {
    redirect:"manual",signal:AbortSignal.timeout(10000),
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apikey": supabaseKey,
      "Authorization": "Bearer " + supabaseKey
    },
    body: JSON.stringify({
      email,
      password,
      data: {
        display_name: displayName,
        full_name: displayName,
        name: displayName
      }
    })
  });

  const payload =
    await signupResponse
      .json()
      .catch(() => ({}));

  if (!signupResponse.ok) {
    return json(
      request,
      {
        ok: false,
        message: mapSignupError(
          payload,
          signupResponse.status
        )
      },
      signupResponse.status
    );
  }

  const requiresEmailConfirmation =
    !payload?.access_token &&
    !payload?.refresh_token;

  return json(request, {
    ok: true,
    requiresEmailConfirmation,
    message: requiresEmailConfirmation
      ? "가입 요청이 완료되었습니다. 이메일 인증 후 관리자 승인을 기다려주세요."
      : "가입 요청이 완료되었습니다. 관리자 승인을 기다려주세요."
  });
}

const build="tn-cookie-20261227-v1";

async function dispatch(request,env){
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,"")||"/";
  if(path==="/health"&&request.method==="GET"){
    config(env);
    const sessionBinding=await env.WEB_SESSIONS.getByName("health").ready();
    const ok=!!env.ASSETS?.fetch&&sessionBinding;
    return json(request,{ok,service:"tonest-login",frontend:"cloudflare-assets",
      assetsBinding:!!env.ASSETS?.fetch,build,sessionBinding,time:new Date().toISOString()},ok?200:503);
  }
  if(url.protocol==="http:"&&["GET","HEAD"].includes(request.method)&&ALLOWED_ORIGINS.has("https://"+url.host)){
    url.protocol="https:";
    return Response.redirect(url.toString(),308);
  }
  if(!ALLOWED_ORIGINS.has(url.origin))return denied(403);
  if(path.startsWith("/api/session/"))return sessions(request,env,path);
  if(path.startsWith("/api/web/"))return gateway(request,env,url);
  if(path==="/api/native/page")return nativeTicket(request,env);
  if(request.method==="OPTIONS"&&isAllowedOrigin(request)){
    return new Response(null,{status:204,headers:corsHeaders(request)});
  }
  if(path==="/auth-config"&&request.method==="GET")return handleAuthConfig(request,env);
  if(path==="/signup"&&request.method==="POST")return handleSignup(request,env);
  if(!["GET","HEAD"].includes(request.method))return denied(405);
  if(!env.ASSETS?.fetch)return denied(503);
  if(path==="/"||path==="/index.html"||path==="/signup")
    return serveHtml(request,env,path==="/signup"?path:"/index.html","auth");
  if(path==="/privacy"||path==="/app")return serveHtml(request,env,path,"public");
  if(WEB.has(path)){
    const view=await nativePage(request,env,path);
    if(view)return view;
    const current=await authorize(request,env);
    if(current.status===503)return denied(503);
    if(current.status!==200){
      const dest=new URL("/",url);
      dest.searchParams.set("next",path+url.search);
      return new Response(null,{status:302,headers:{location:dest.href,"cache-control":"private, no-store"}});
    }
    if(current.level<WEB.get(path)){
      return new Response('<!doctype html><html lang="ko"><meta charset="utf-8"><title>접근 권한</title><p>이 화면을 볼 권한이 없습니다.</p><a href="/home">운영 홈으로</a></html>',
        {status:403,headers:{"content-type":"text/html; charset=utf-8","cache-control":"private, no-store"}});
    }
    return serveHtml(request,env,path,"web");
  }
  // No default pass-through for encoded, alternate or new HTML routes.
  if(!/^\/(?:[\w-]+\.(?:js|css|png|ico|webp|svg|woff2?)|app_version\.json|downloads\/[\w.-]+\.apk)$/.test(url.pathname))
    return denied(404);
  const asset=await env.ASSETS.fetch(request);
  if(path!=="/tn-web-session.js")return asset;
  const headers=new Headers(asset.headers);
  headers.set("cache-control","no-store");
  return new Response(asset.body,{status:asset.status,headers});
}

export default {
  async fetch(request,env){
    try{return harden(await dispatch(request,env),request)}
    catch{
      // Never log credential payloads, upstream responses, headers or ticket IDs.
      console.warn("TONEST_WEB_AUTH_UNAVAILABLE");
      return harden(denied(503),request);
    }
  }
};
