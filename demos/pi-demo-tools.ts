// A Pi extension for the voice demo: a `navigate` tool that opens a page of the workspace in the live preview
// people watch beside the conversation. demos/run-demo.sh loads it (pi --extension) and sets DEMO_URL to the demo
// server; without DEMO_URL it registers nothing.
import { basename } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function (pi: ExtensionAPI) {
	const base = process.env.DEMO_URL;
	if (!base) return;
	// The demo server knows a workspace by its folder name, which is Pi's working directory.
	const workspace = basename(process.cwd());

	pi.registerTool({
		name: "navigate",
		label: "Navigate",
		description:
			"Open a page of this project in the live preview the person sees beside the conversation. Use it whenever " +
			"they ask to go to or see a part of the site, and before answering a question that a page answers, so they " +
			"see where the answer comes from. The project's README lists which page answers what.",
		parameters: Type.Object({
			page: Type.String({
				description: "Path of the page in this project, optionally with an #anchor, e.g. 'group.html' or 'index.html#research'",
			}),
			lang: Type.Optional(
				Type.Union([Type.Literal("zh"), Type.Literal("en")], {
					description: "Show the page in Chinese (zh) or English (en): the language the person speaks",
				}),
			),
		}),

		async execute(_toolCallId, params) {
			const response = await fetch(`${base}/demo/workspaces/${encodeURIComponent(workspace)}/navigate`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(params),
			});
			const data = (await response.json().catch(() => ({}))) as { page?: string; error?: string };
			if (data.error === "no_such_page") throw new Error(`There is no page ${params.page} in this project.`);
			if (!response.ok) throw new Error(`The preview could not be changed (HTTP ${response.status}).`);
			return { content: [{ type: "text", text: `The preview now shows ${data.page}.` }], details: undefined };
		},
	});
}
