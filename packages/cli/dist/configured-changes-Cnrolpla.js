import { client } from "./dist-B7I1oxhj.js";
import { safeText } from "./safe-text-CavOnB3a.js";

//#region ../sdk-public/dist/gen/gate-binding-transfer/functions.js
/** GET /v1/gate/bindings/export */
const gateBindingTransferExportConfigV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/gate/bindings/export",
		...options
	});
};
/** POST /v1/gate/bindings/import */
const gateBindingTransferImportConfigV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/gate/bindings/import",
		...options
	});
};

//#endregion
//#region src/commands/gates/configured-changes.ts
const gates = (n) => `${n} gate${n === 1 ? "" : "s"}`;
const issues = (n) => `${n} more issue${n === 1 ? "" : "s"}`;
/**
* `#   ENG-2  <gate name>` per gate, then "... and N more issues". Server
* text is printed through `safeText`: a gate name any member can author
* must never carry a terminal control sequence.
*/
function listLines(list) {
	const rows = list.issues.map((issue) => ({
		id: safeText(issue.identifier),
		names: issue.gates.map((g) => safeText(g.name))
	}));
	const width = Math.max(...rows.map((r) => r.id.length));
	const lines = rows.flatMap((r) => r.names.map((name) => `#   ${r.id.padEnd(width)}  ${name}`));
	if (list.issues_truncated > 0) lines.push(`#   ... and ${issues(list.issues_truncated)}`);
	return lines;
}
function configuredChangeLines(result) {
	const would = result.dry_run === true;
	if (result.impact_unavailable_reason) return [`# Could not tell which deployed gates ${would ? "this would make able to run, or stop" : "this made able to run, or stopped"}: ${safeText(result.impact_unavailable_reason)}`];
	if (!result.now_configured || !result.no_longer_configured) return [`# The server did not report which deployed gates this ${would ? "would make able to run, or stop" : "made able to run, or stopped"}.`];
	const out = [];
	const { now_configured: now, no_longer_configured: gone } = result;
	if (now.total_gates > 0) {
		const one = now.total_gates === 1;
		out.push(would ? `# ${gates(now.total_gates)} would be able to run (${one ? "it is" : "they are"} unconfigured now):` : `# ${gates(now.total_gates)} can now run (${one ? "it was" : "they were"} unconfigured):`);
		out.push(...listLines(now));
		if (!would && now.issues.length > 0) {
			out.push(`# Run ${one ? "it" : "them"}, one command per issue:`);
			for (const i of now.issues) out.push(`#   levr gates run ${safeText(i.identifier)}`);
			if (now.issues_truncated > 0) out.push(`#   (and the ${issues(now.issues_truncated)} not listed: \`levr gates run <issue>\` for each)`);
		}
	}
	if (gone.total_gates > 0) {
		out.push(would ? `# ${gates(gone.total_gates)} would no longer run (no binding would supply ${gone.total_gates === 1 ? "its" : "their"} command):` : `# ${gates(gone.total_gates)} can no longer run (no binding supplies ${gone.total_gates === 1 ? "its" : "their"} command now):`);
		out.push(...listLines(gone));
	}
	return out;
}

//#endregion
export { configuredChangeLines, gateBindingTransferExportConfigV1, gateBindingTransferImportConfigV1 };