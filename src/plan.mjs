// OAuth credentials stay in Surge's local script storage. Never put them in module
// arguments, web state, or model-provider settings. Only fixed OpenAI hosts see them.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { PKCS1_SHA256 } from "micro-rsa-dsa-dh/rsa.js";
import { base64ToBytes, bytesToBase64 } from "./bytes.mjs";

const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const direct = "chatgpt.tokens.use.direct";
const redirect = "http://127.0.0.1:18453/auth/callback";
const registration = "dynamic_agent_client";
const key = name => "SiriLLMPlanV1_" + name;
const read = name => {
	try { return JSON.parse(globalThis.$persistentStore?.read(key(name)) || "null"); }
	catch { return null; }
};
const write = (name, data) => {
	if (!globalThis.$persistentStore.write(JSON.stringify(data), key(name))) throw Error("无法保存到 Surge 本机存储。");
};
// Surge's script context can lack subtle, Web encoders or even getRandomValues.
// These inputs (PKCE, JWS signing input and the authorization descriptor) are ASCII.
function encode(text) {
	if (/[^\x00-\x7f]/.test(text)) throw Error("登录参数格式无效。");
	return Uint8Array.from(text, ch => ch.charCodeAt(0));
}
const url64 = bytes => bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
function decode(text) {
	const bytes = base64ToBytes(text);
	const json = typeof TextDecoder === "function" ? new TextDecoder("utf-8", {fatal:true}).decode(bytes)
		: decodeURIComponent(Array.from(bytes, b => "%" + b.toString(16).padStart(2, "0")).join(""));
	return JSON.parse(json);
}
function randomSource() {
	try { return typeof globalThis.crypto?.getRandomValues === "function" ? globalThis.crypto : null; }
	catch { return null; }
}
function loginBytes(browserRandom) {
	const source = randomSource();
	if (source) return source.getRandomValues(new Uint8Array(112));
	// The HTTPS settings page generates fresh bytes only when the script has no CSPRNG.
	if (!Array.isArray(browserRandom) || browserRandom.length !== 112 ||
		!browserRandom.every(n => Number.isInteger(n) && n >= 0 && n <= 255))
		throw Error("请用 Safari 重新打开模型页，以获取登录所需的安全随机数。");
	return Uint8Array.from(browserRandom);
}
function hostId(bytes) {
	bytes[6] = (bytes[6] & 15) | 64;
	bytes[8] = (bytes[8] & 63) | 128;
	const h = bytesToHex(bytes);
	return "urn:uuid:" + [h.slice(0,8), h.slice(8,12), h.slice(12,16), h.slice(16,20), h.slice(20)].join("-");
}
const formBody = fields => Object.entries(fields).map(([k,v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&");
const granted = scope => typeof scope === "string" && scope.split(/\s+/).includes(direct);
export function planStatus() {
	const saved = read("session");
	const pending = read("pending");
	return { needsRandom: !randomSource(), pairing: pending?.until > Date.now() ? pending.state.slice(0,8) : "", connected: !!saved?.access, model: saved?.model || "", label: saved?.label || "" };
}

function http(url, { form, token, payload, timeout = 15, policy } = {}) {
	const method = form || payload ? "post" : "get";
	const headers = form ? { "Content-Type": "application/x-www-form-urlencoded" } : {};
	if (token) headers.Authorization = "Bearer " + token;
	if (payload) Object.assign(headers, { "Content-Type": "application/json", Accept: "text/event-stream" });
	const body = form ? formBody(form) : payload ? JSON.stringify(payload) : undefined;
	return new Promise((resolve, reject) => {
		$httpClient[method]({ url, method: method.toUpperCase(), headers, timeout, "auto-redirect": false, "auto-cookie": false,
			...(policy && { policy }), ...(body && { body }) }, (err, response, text) => {
			const status = Number(response?.status ?? response?.statusCode);
			if (err || !status) return reject(Error("无法连接 OpenAI，请检查网络。"));
			if (status === 429) return reject(Error("达到用量或频率限制，请查看 ChatGPT 设置中的使用情况。"));
			if (status === 204 && url === issuer+"/api/accounts/oauth/revoke") return resolve("");
			if (status !== 200) return reject(Error("OpenAI HTTP " + status + (status === 401 || form ? "，请在模型页重新授权。" : "")));
			if (payload || !text) return resolve(text);
			try { resolve(JSON.parse(text)); } catch { reject(Error("OpenAI 响应格式异常。")); }
		});
	});
}

export async function startLogin(add = false, browserRandom) {
	const bytes = loginBytes(browserRandom);
	let host = read("host");
	if (!host) {
		host = hostId(bytes.slice(96));
		write("host", host);
	}
	const previous = add ? null : read("registration");
	const state = url64(bytes.subarray(0,24)), nonce = url64(bytes.subarray(24,48)), verifier = url64(bytes.subarray(48,96));
	const challenge = url64(sha256(encode(verifier)));
	write("pending", { state, nonce, verifier, previous, until: Date.now() + 600000 });
	// The helper constructs the authorization URL locally; the verifier stays here.
	return { ok: true, plan: planStatus(), link: "http://127.0.0.1:18453/#" + url64(encode(JSON.stringify({
		state, nonce, challenge, host, client: previous?.client || registration,
	}))) };
}

async function validate(jwt, client, pending) {
	const [h,p,s,extra] = jwt.split(".");
	const header = decode(h);
	if (extra !== undefined || !s || !header.kid || header.alg !== "RS256") throw Error();
	const { keys } = await http(issuer + "/.well-known/jwks.json");
	const jwk = keys.find(k => k.kid === header.kid && k.kty === "RSA" && (!k.use || k.use === "sig") && (!k.alg || k.alg === "RS256"));
	if (!jwk || (jwk.key_ops && !jwk.key_ops.includes("verify")) ||
		![h,p,s,jwk.n,jwk.e].every(x => typeof x === "string" && /^[A-Za-z0-9_-]+$/.test(x))) throw Error();
	const modulus = base64ToBytes(jwk.n);
	if (modulus.length < 256 || (modulus.length === 256 && modulus[0] < 128) || modulus.length > 1024) throw Error();
	const publicKey = { n: BigInt("0x" + bytesToHex(modulus)), e: BigInt("0x" + bytesToHex(base64ToBytes(jwk.e))) };
	if (!PKCS1_SHA256.verify(publicKey, encode(h+"."+p), base64ToBytes(s))) throw Error();
	const id = decode(p);
	const audience = Array.isArray(id.aud) ? id.aud : [id.aud];
	const now = Date.now()/1000;
	if (id.iss !== issuer || !audience.includes(client) || ((audience.length > 1 || id.azp) && id.azp !== client) ||
		id.nonce !== pending.nonce || !Number.isFinite(id.exp) || id.exp <= now || id.nbf > now || id.iat > now+60 ||
		typeof id.sub !== "string" || !id.sub || (pending.previous && id.sub !== pending.previous.subject)) throw Error();
	return { subject: id.sub, label: id.email ? id.email.slice(0,2) + "…@" + id.email.split("@").pop() : "已连接" };
}

function credentials(t, old) {
	const scope = t.scope ?? old?.scope;
	if (!granted(scope)) throw Error("未授权使用 ChatGPT 套餐。");
	if (!t.access_token || !Number.isFinite(t.expires_in) || t.expires_in <= 0 || t.token_type?.toLowerCase() !== "bearer")
		throw Error("订阅授权无效。");
	return { ...old, scope, access: t.access_token, refresh: t.refresh_token || old?.refresh, expires: Date.now()+1000*t.expires_in };
}
async function catalog(token) {
	const result = await http(resource+"/models", { token });
	const ids = result.models?.filter(m => m.visibility === "list" && typeof m.slug === "string").map(m => m.slug);
	if (!ids?.length) throw Error("账号没有可用的订阅模型。");
	return ids;
}
export function cancelLogin() {
	write("pending", null);
	return { ok:true, plan:planStatus() };
}
export async function finishLogin(value) {
	const pending = read("pending");
	if (!pending || pending.busy || !(pending.until > Date.now())) throw Error("授权已过期，请重新开始。");
	let callback;
	try { callback = decode(String(value).trim()); } catch { throw Error("请粘贴本机回调页提供的完整配对结果。"); }
	const client = callback?.client || pending.previous?.client;
	if (callback?.state !== pending.state || typeof callback?.code !== "string" || !callback.code ||
		typeof client !== "string" || !client || client === registration ||
		(pending.previous && pending.previous.client !== client)) throw Error("配对结果和本次登录不匹配。");
	write("pending", {state:pending.state, busy:true});
	const t = await http(issuer+"/api/accounts/oauth/token", { form: { grant_type: "authorization_code", client_id: client,
		code: callback.code, code_verifier: pending.verifier, redirect_uri: redirect, resource } });
	let identity;
	try { identity = await validate(t.id_token, client, pending); } catch { throw Error("ChatGPT 身份验证失败。"); }
	const session = credentials(t);
	const ids = await catalog(session.access);
	if (read("pending")?.state !== pending.state) throw Error("已取消登录。");
	write("pending", null);
	if (read("session")?.client && read("session").client !== client) throw Error("先退出当前账号再切换。");
	write("registration", { client, subject: identity.subject });
	write("session", { ...session, client, label: identity.label, model: ids[0] });
	return { ok: true, plan: planStatus() };
}

export async function disconnect() {
	const s = read("session");
	write("pending", null);
	write("session", null);
	if (s) globalThis.$persistentStore.write("{}", "SiriLLMSessions");
	let revoked = false;
	if (s?.refresh) {
		try {
			await http(issuer+"/api/accounts/oauth/revoke", { form: { token: s.refresh, token_type_hint:"refresh_token", client_id:s.client } });
			revoked = true;
		} catch { /* Report local-only logout. */ }
	}
	return { ok: true, revoked, plan: planStatus() };
}

async function access() {
	const s = read("session");
	if (!s || !granted(s.scope)) throw Error("请在模型页登录 ChatGPT 并授权套餐。");
	if (s.expires > Date.now()+90000) return s.access;
	if (!s.refresh) throw Error("请在模型页重新授权。");
	if (read("lock")?.until > Date.now()) throw Error("正在更新授权，请稍后重试。");
	// Local concurrency marker only. It is never used as a credential or sent over HTTP.
	const id = globalThis.$script?.sessionID || Date.now() + "-" + Math.random();
	write("lock", { id, until:Date.now()+25000 });
	try {
		await new Promise(resolve => setTimeout(resolve, 80));
		if (read("lock")?.id !== id || read("session")?.access !== s.access) throw Error("授权状态变化，请重试。");
		const next = credentials(await http(issuer+"/api/accounts/oauth/token", { form: {
			grant_type:"refresh_token", client_id:s.client, refresh_token:s.refresh, resource,
		} }), s);
		if (read("session")?.access !== s.access) throw Error("已切换授权。");
		write("session", next);
		return next.access;
	} finally { if (read("lock")?.id === id) write("lock", null); }
}
export const planModels = async () => catalog(await access());

export async function planResponse(payload, timeout, policy) {
	const token = await access();
	const { model, input, instructions, tools } = payload;
	const request = { model, input, instructions, stream:true, store:false };
	if (tools?.some(t => t.type === "web_search")) request.tools = [{ type:"web_search" }];
	const raw = await http(resource+"/responses", { token, payload: request, timeout, policy });
	let text = "";
	const annotations = [];
	for (const block of raw.split(/\r?\n\r?\n/)) {
		const data = block.split(/\r?\n/).filter(s => s.startsWith("data:")).map(s => s.slice(5).trimStart()).join("\n");
		if (!data || data === "[DONE]") continue;
		let event;
		try { event = JSON.parse(data); } catch { throw Error("模型响应格式异常。"); }
		if (event.type === "response.output_text.delta") text += event.delta;
		if (event.type === "response.output_text.annotation.added") annotations.push(event.annotation);
		if (["response.failed","error","response.incomplete"].includes(event.type)) throw Error("模型未能完成回答。");
		if (event.type === "response.completed") {
			if (event.response?.status && event.response.status !== "completed") break;
			if (event.response?.output?.some(i => i.type === "message")) return event.response;
			if (text) return { output:[{ type:"message", content:[{ type:"output_text", text, annotations }] }] };
			break;
		}
	}
	throw Error("ChatGPT 未返回完整回答。");
}
