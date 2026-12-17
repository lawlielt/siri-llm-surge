import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { surge, setInput } from "./surge-global.mjs";
import { handleApi } from "../src/web-api.mjs";
import { openPanel } from "./panel-harness.mjs";
import { argString, composeBody, joinDeltas, parseFrames, siriBody, visionBody } from "./helpers.mjs";
import { run } from "../src/main.mjs";
import { planModels, planResponse } from "../src/plan.mjs";

const plan = (op, result) => handleApi("plan", JSON.stringify({ op, result }));
const encoded = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const begin = async () => {
	const result = await plan("start");
	assert.equal(result.ok, true, result.error);
	const url = new URL(result.link);
	assert.equal(url.origin, "http://127.0.0.1:18453");
	const p = JSON.parse(Buffer.from(url.hash.slice(1), "base64url"));
	assert.equal(p.verifier, undefined);
	assert.equal(result.plan.pairing, p.state.slice(0,8));
	return p;
};
const client = "oaiapp_test";
const pair = p => encoded({ state:p.state, client, code:"temporary" });
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength:2048 });
const api = "https://api.openai.com/v1";
const auth = "https://auth.openai.com";
function mock(t, p, claims = {}) {
	const now = Math.floor(Date.now()/1000);
	const head = encoded({alg:"RS256",kid:"abc"}) + "." + encoded({iss:auth, sub:"account", aud:client,
		nonce:p.nonce, iat:now, exp:now+1200, ...claims});
	let jwt = head + "." + sign("sha256", Buffer.from(head), privateKey).toString("base64url");
	const state = { answer:"pong", calls:[], corruptSignature() {
		const [a,b,sig] = jwt.split(".");
		const bytes = Buffer.from(sig,"base64url");
		bytes[0] ^= 1;
		jwt = a+"."+b+"."+bytes.toString("base64url");
	} };
	function request(req, cb) {
		state.calls.push(req);
		const respond = x => cb(null, {status:200}, typeof x === "string" ? x : JSON.stringify(x));
		if (req.url === auth+"/.well-known/jwks.json") return respond({ keys:[{...publicKey.export({format:"jwk"}),kid:"abc"}] });
		if (req.url === auth+"/api/accounts/oauth/token") {
			const form = new URLSearchParams(req.body);
			assert.equal(form.get("client_id"),client);
			assert.equal(form.get("resource"),api);
			const refresh = form.get("grant_type") === "refresh_token";
			if (refresh) assert.equal(form.get("refresh_token"), "old-secret");
			else {
				assert.equal(form.get("redirect_uri"), "http://127.0.0.1:18453/auth/callback");
				assert.equal(createHash("sha256").update(form.get("code_verifier")).digest("base64url"), p.challenge);
			}
			return respond({ id_token:jwt, token_type:"Bearer", scope:"chatgpt.tokens.use.direct", expires_in:refresh ? 3600 : 65,
				access_token:refresh ? "new-access" : "test-access", refresh_token:refresh ? "new-secret" : "old-secret" });
		}
		if (req.url === auth+"/api/accounts/oauth/revoke") {
			assert.equal(new URLSearchParams(req.body).get("token"), "new-secret");
			return respond("");
		}
		if (req.url === api+"/models") return respond({models:[{visibility:"list",slug:"phone-gpt"}]});
		assert.equal(req.url,api+"/responses");
		assert.equal(req.headers.Authorization, "Bearer new-access");
		state.payload = JSON.parse(req.body);
		return respond("data: " + JSON.stringify({type:"response.output_text.delta",delta:state.answer}) + "\n\n" +
			(state.truncate ? "" : 'data: {"type":"response.completed","response":{"status":"completed"}}\n\n'));
	}
	t.mock.method(globalThis.$httpClient, "post", request);
	t.mock.method(globalThis.$httpClient, "get", request);
	return state;
}
test("iPhone 模型页可以发起和取消配对", async () => {
	const panel = await openPanel({args:{Provider:"plan", PlanCreate:"1", PlanEdit:"1"}});
	panel.section("对话模型");
	panel.switchOf("生成图片").click();
	assert.equal(panel.switchOf("生成图片").getAttribute("aria-checked"),"false");
	assert.equal(panel.switchOf("编辑图片").getAttribute("aria-checked"),"true");
	panel.switchOf("生成图片").click();
	assert.equal(panel.switchOf("生成图片").getAttribute("aria-checked"),"true");
	panel.cardButton("对话模型","使用 ChatGPT 登录").click();
	await panel.settle();
	assert.ok((await handleApi("state")).plan.pairing);
	assert.ok(panel.cardButton("对话模型","复制 a-Shell 命令"));
	panel.cardButton("对话模型","取消").click();
	await panel.settle();
	assert.equal((await handleApi("state")).plan.pairing,"");
});
test("拒绝错误的 state、nonce 和重复使用的配对结果", async t => {
	surge.reset();
	const p = await begin();
	const m = mock(t,p,{nonce:"other"});
	assert.equal((await plan("finish",pair({state:"other"}))).ok,false);
	assert.equal(m.calls.length,0);
	assert.match((await plan("finish",pair(p))).error,/身份验证/);
	assert.equal((await plan("finish",pair(p))).ok,false);
	assert.equal((await handleApi("state")).plan.connected,false);
});
test("手机配对、续期、对话、写作、视觉、独立图像开关和退出", async t => {
	surge.reset();
	const p = await begin();
	const m = mock(t,p);
	const result = await plan("finish",pair(p));
	assert.equal(result.ok,true,result.error);
	assert.deepEqual(await planModels(),["phone-gpt"]);
	assert.doesNotMatch(JSON.stringify([result,await handleApi("state")]),/old-secret|new-secret|test-access|new-access|code_verifier/);
	async function ask(body,extra={}) {
		setInput({body,argument:argString({Provider:"plan",WebSearch:"1", ...extra})});
		await run();
		return joinDeltas(parseFrames(surge.done.at(-1).response.body)).raw;
	}
	const msg = [{type:"text",text:"test"}];
	assert.match(await ask(siriBody(msg)),/pong/);
	assert.equal(m.payload.model,"phone-gpt");
	assert.equal(m.payload.store,false);
	assert.equal(m.payload.stream,true);
	assert.deepEqual(m.payload.tools,[{type:"web_search"}]);
	assert.match(await ask(composeBody(msg)),/pong/);
	assert.match(await ask(visionBody([...msg,{type:"image_url",image_url:{url:"data:image/jpeg;base64,QUJDRA=="}}])),/pong/);
	assert.match(JSON.stringify(m.payload.input),/input_image/);
	m.answer = "[[CREATE]] draw a planet";
	assert.match(await ask(siriBody(msg), {ImageProvider:"openai",OpenAIKey:"test-key"}),/请打开 ChatGPT/);
	assert.match(await ask(siriBody(msg),{PlanCreate:"0"}),/已关闭/);
	m.answer = "[[EDIT]] move the sun";
	assert.match(await ask(siriBody(msg),{PlanEdit:"0"}),/已关闭/);
	assert.match(await ask(siriBody(msg)),/附上原图/);
	m.truncate = true;
	await assert.rejects(planResponse({model:"phone-gpt",input:[]}),/完整回答/);
	assert.equal((await plan("disconnect")).revoked,true);
	assert.equal((await handleApi("state")).plan.connected,false);
	await assert.rejects(planModels(),/登录/);
});

test("模块中的检测页、模型入口和接口分开匹配，接口保留令牌校验", async () => {
	const { renderModule } = await import("../src/module.mjs");
	const { run: web } = await import("../src/web.mjs");
	const module = renderModule({ version:"test", date:"2026-12-17" });
	const rules = [...module.matchAll(/^(SiriLLM\.\w+) = type=http-request, pattern=([^,]+), (.*)$/gm)];
	const host = "https://oauth2-open.qianwen.com";
	const match = url => rules.filter(([, , pattern]) => new RegExp(pattern).test(url)).map(m => m[1]);
	for (const path of ["/gateway/oauth/banned", "/siri-llm/?t=123", "/siri-llm/check", "/siri-llm/model?test=1", ":443/siri-llm/model"])
		assert.deepEqual(match(host+path), ["SiriLLM.web"]);
	assert.deepEqual(match(host+"/siri-llm/api/state"), ["SiriLLM.api"]);
	assert.deepEqual(match(host+".example.org/siri-llm/model"), []);
	assert.doesNotMatch(rules.find(m => m[1] === "SiriLLM.web")[3], /requires-body/);
	assert.match(rules.find(m => m[1] === "SiriLLM.api")[3], /requires-body=1/);
	surge.reset();
	async function get(path, method="GET") {
		setInput({url:host+path, argument:'Provider="plan"'});
		globalThis.$request.method = method;
		await web();
		return surge.done.at(-1).response;
	}
	for (const path of ["/siri-llm/check","/siri-llm/?siri_check=2046"]) {
		const probe = await get(path);
		assert.equal(probe.status,200);
		assert.match(probe.body,/^SiriLLM.web OK/);
		assert.equal(surge.store.has("SiriLLMPanelToken"),false);
	}
	const page = await get("/siri-llm/model");
	assert.equal(page.status,200);
	assert.match(page.body,/"models":true/);
	assert.match(page.body,/已接通 Surge/);
	assert.equal((await get("/siri-llm/api/state","POST")).status,401);
	assert.equal((await get("/gateway/oauth/banned")).status,302);
	assert.equal(surge.calls.length,0);
});

function simulateEngine(t, crypto) {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
	Object.defineProperty(globalThis, "crypto", { value: crypto, configurable:true });
	t.after(() => Object.defineProperty(globalThis, "crypto", descriptor));
}
test("Surge 仅提供 getRandomValues 时也能完成 PKCE、验签、续期和登出", async t => {
	surge.reset();
	simulateEngine(t, { getRandomValues: crypto.getRandomValues.bind(crypto) });
	const p = await begin();
	assert.match(p.host, /^urn:uuid:[a-f0-9-]{36}$/);
	mock(t,p);
	assert.equal((await plan("finish",pair(p))).ok,true);
	assert.deepEqual(await planModels(),["phone-gpt"]);
	assert.equal((await plan("disconnect")).revoked,true);
});
test("Surge 缺少 crypto 时只接受浏览器提供的完整随机材料，续期不依赖浏览器", async t => {
	surge.reset();
	const browserRandom = Array.from(crypto.getRandomValues(new Uint8Array(112)));
	simulateEngine(t, undefined);
	assert.equal((await handleApi("state")).plan.needsRandom, true);
	assert.equal((await plan("start")).ok,false);
	const start = bytes => handleApi("plan",JSON.stringify({op:"new",browserRandom:bytes}));
	assert.equal((await start(browserRandom.slice(1))).ok,false);
	const res = await start(browserRandom);
	const p = JSON.parse(Buffer.from(new URL(res.link).hash.slice(1),"base64url"));
	assert.equal(p.verifier,undefined);
	assert.doesNotMatch(JSON.stringify(res),/browserRandom|code_verifier/);
	mock(t,p,{name:"示例用户"});
	assert.equal((await plan("finish",pair(p))).ok,true);
	assert.deepEqual(await planModels(),["phone-gpt"]);
	assert.equal((await plan("disconnect")).revoked,true);
});
test("缺少 subtle 时篡改的 RS256 签名仍被拒绝", async t => {
	surge.reset();
	simulateEngine(t, { getRandomValues: crypto.getRandomValues.bind(crypto) });
	const p = await begin();
	const m = mock(t,p);
	m.corruptSignature();
	assert.match((await plan("finish",pair(p))).error,/身份验证/);
	assert.equal((await handleApi("state")).plan.connected,false);
	assert.ok(!m.calls.some(req=>req.url===api+"/models"));
});
