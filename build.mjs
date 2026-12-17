import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { bundleOptions } from "./bundle-options.mjs";
import { renderModule } from "./src/module.mjs";

if (process.argv[2] !== "module") {
	await build(bundleOptions);
} else {
	// Pin all scripts to the same revision, so a module update is atomic.
	const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
	const rev = git("rev-parse", "--verify", "HEAD");
	const base = "https://raw.githubusercontent.com/lawlielt/siri-llm-surge/" + rev + "/dist";
	const { version } = JSON.parse(readFileSync("package.json", "utf8"));
	for (const name of Object.keys(bundleOptions.entryPoints)) {
		const file = "dist/" + name + ".js";
		if (git("hash-object", file) !== git("rev-parse", rev + ":" + file)) throw Error("Commit the rebuilt scripts first.");
	}
	const date = git("show", "-s", "--format=%ct", rev);
	const timestamp = new Date(Number(date) * 1000).toISOString().slice(0,19).replace("T", " ");
	const module = renderModule({ version, date: timestamp, scriptBase: base });
	if (!module.includes('Provider:"plan"') || module.split("script-path=" + base + "/").length !== 7) throw Error("Unexpected module format");
	writeFileSync("Siri.LLM.sgmodule", module);
}
