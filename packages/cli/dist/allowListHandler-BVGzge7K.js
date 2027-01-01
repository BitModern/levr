import "./package-hiWw4AOk.js";
import "./dist-ClMbEvHb.js";
import "./sdk-client-dWt8K-NB.js";
import "./token-refresh-x5UWWHeY.js";
import "./env-uauulv-y.js";
import "./resolve-token-DzochwOb.js";
import "./workspace-store-jCQFiXsz.js";
import "./resolve-workspace-B7kPkxUI.js";
import "./dist-Cq3RR4n9.js";
import "./connect-0ictF4OR.js";
import { safeText } from "./safe-text-BDEvMPql.js";
import { CONNECTIONS_ROUTES, callRoute, fail, fieldsOf, openConnection, printLine, reportRefusal } from "./onDemandHandler-BnObfqr9.js";

//#region src/commands/connections/allowListHandler.ts
/** One project as a printed line; null when the answer is not a project. */
function projectLine(raw) {
	const row = fieldsOf(raw);
	if (typeof row["jira_project_id"] !== "string" || typeof row["allowed"] !== "boolean" || typeof row["blocked"] !== "boolean") return null;
	const status = row["blocked"] ? "blocked by a Jira admin" : row["allowed"] ? "allowed" : "not allowed";
	return [
		row["jira_project_id"],
		row["project_key"],
		row["project_name"]
	].filter((part) => typeof part === "string").map(safeText).concat(status).join("  ");
}
async function allowListList(ctx, flags) {
	const path = await openConnection(ctx, "jira", flags);
	if (!path) return;
	const answer = await callRoute(CONNECTIONS_ROUTES.allowList, { path });
	if (!answer.ok) return reportRefusal(ctx, answer);
	const lines = Array.isArray(answer.data) ? answer.data.map(projectLine) : [null];
	if (!lines.every((line) => line !== null)) return fail(ctx, "The server's answer is not an allow-list.");
	if (lines.length === 0) ctx.logger.info("No project is on this connection's allow-list.");
	for (const line of lines) printLine(ctx, line);
}
async function allowListSet(ctx, allowed, flags, jiraProjectId) {
	const path = await openConnection(ctx, "jira", flags);
	if (!path) return;
	const answer = await callRoute(CONNECTIONS_ROUTES.setAllowance, {
		path: {
			...path,
			jiraProjectId
		},
		body: {
			allowed,
			...flags["project-key"] !== void 0 && { project_key: flags["project-key"] },
			...flags["project-name"] !== void 0 && { project_name: flags["project-name"] }
		}
	});
	if (!answer.ok) {
		if (fieldsOf(answer.error)["code"] === "project_not_listed") return fail(ctx, allowed ? "This project is not on the list yet. Pass --project-key and --project-name to add it." : "This project is not on the list, so there is nothing to stop.");
		return reportRefusal(ctx, answer);
	}
	const line = projectLine(answer.data);
	if (line === null) return fail(ctx, "The server's answer is not a project. Run 'levr jira allow-list list' to check the list.");
	ctx.logger.success(line);
}

//#endregion
export { allowListList, allowListSet };