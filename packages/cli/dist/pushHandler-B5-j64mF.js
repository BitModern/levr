import "./package-hiWw4AOk.js";
import { client } from "./dist-ClMbEvHb.js";
import { configureClient, detectSource, getCiMetadata, getImport, uploadImport } from "./sdk-client-dWt8K-NB.js";
import { REFRESH_TIMEOUT_MS, TransientRefreshError } from "./token-refresh-x5UWWHeY.js";
import { getApiUrl, getAutomationSourceIdOverride, getSourceOverride, getTeamId } from "./env-uauulv-y.js";
import { resolveToken } from "./resolve-token-DzochwOb.js";
import "./workspace-store-jCQFiXsz.js";
import { resolveWorkspaceFor } from "./resolve-workspace-B7kPkxUI.js";
import "./dist-Cq3RR4n9.js";
import { sleep } from "./sleep-B0hfsU_-.js";
import { resolveArtifactPath, uploadArtifactFile } from "./artifact-upload-W387JkXL.js";
import { loginRenewer } from "./login-renewer-CPvR7gUH.js";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import ora from "ora";

//#region src/utils/push-artifacts.ts
const ARTIFACT_UPLOAD_CONCURRENCY = 4;
function formatArtifactSummary(s) {
	return `Artifacts: uploaded ${s.uploaded}, deduplicated ${s.deduplicated}, skipped ${s.skipped} (too large), missing ${s.missing}, rejected ${s.rejected} (outside the working directory), failed ${s.failed}`;
}
async function uploadReportArtifacts(options) {
	const summary = {
		uploaded: 0,
		deduplicated: 0,
		skipped: 0,
		missing: 0,
		rejected: 0,
		failed: 0
	};
	const tasks = [];
	for (const result of options.results) for (const att of result.attachments) {
		if (att.stored || !att.path) continue;
		const ref = att.path;
		const upload = async () => {
			let resolved = resolveArtifactPath(ref, options.artifactsDir, options.root);
			if (resolved && resolved.status === "missing") resolved = resolveArtifactPath(ref, options.reportDir, options.root) ?? resolved;
			if (resolved === null) {
				summary.rejected += 1;
				options.onProblem?.(ref, "rejected");
				return;
			}
			if (resolved.status === "missing") {
				summary.missing += 1;
				options.onProblem?.(ref, { status: "missing" });
				return;
			}
			await options.renewLogin?.();
			const outcome = await uploadArtifactFile({
				target: {
					relatedType: "automation_run_result",
					relatedId: result.id
				},
				filePath: resolved.path,
				validated: resolved,
				name: att.name ?? void 0,
				kind: att.kind,
				attemptIndex: att.attempt_index
			});
			switch (outcome.status) {
				case "uploaded":
					summary.uploaded += 1;
					return;
				case "deduplicated":
					summary.deduplicated += 1;
					return;
				case "skipped":
					summary.skipped += 1;
					break;
				case "missing":
					summary.missing += 1;
					break;
				case "rejected":
					summary.rejected += 1;
					break;
				case "failed":
					summary.failed += 1;
					break;
			}
			options.onProblem?.(ref, outcome);
		};
		tasks.push(async () => {
			try {
				await upload();
			} catch (err) {
				summary.failed += 1;
				options.onProblem?.(ref, {
					status: "failed",
					message: err instanceof Error ? err.message : String(err)
				});
			}
		});
	}
	await runBounded(tasks, options.concurrency ?? ARTIFACT_UPLOAD_CONCURRENCY);
	return summary;
}
/** Run tasks with at most `limit` in flight. Tasks must not throw. */
async function runBounded(tasks, limit) {
	let next = 0;
	const worker = async () => {
		while (next < tasks.length) {
			const task = tasks[next++];
			if (task) await task();
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
}

//#endregion
//#region src/utils/wait-for-import.ts
const FIRST_DELAY_MS = 2e3;
const MAX_DELAY_MS = 5e3;
const BACKOFF = 1.25;
/** One stuck status read must not use up the whole wait. */
const MAX_REQUEST_MS = 3e4;
/** A stuck login renewal must not hold back the status reads. */
const MAX_RENEW_MS = 1e4;
/**
* Whether an import job in this status has ended. A status the API adds does
* not compile until it is classified here.
*/
const HAS_ENDED = {
	queued: false,
	processing: false,
	completed: true,
	completed_with_warnings: true,
	failed: true
};
/** A status this CLI does not know counts as still running. */
function isTerminalStatus(status) {
	return status !== void 0 && HAS_ENDED[status] === true;
}
/**
* Read an import job until it ends or `deadline` (epoch ms) passes.
*
* A 5xx, a 429 and a network error say nothing about the job, so they are
* retried until the deadline. Any other error, 401, 403 and 404 among them,
* would be the same on the next read: it throws at once.
*
* `renewLogin` runs before each read, because a wait can outlive a stored
* login. When it fails or gets stuck, the read goes on with the current login,
* which is renewed minutes before it expires; one that has really ended gets a
* 401 there. What to tell the user about a failure is up to the caller. None
* starts so late that its request could still run after the deadline.
*/
async function waitForImport(jobId, options) {
	const { includeResults, deadline, renewLogin } = options;
	const MAX_POLLS = Math.ceil((deadline - Date.now()) / FIRST_DELAY_MS) + 1;
	let lastError;
	let delay = FIRST_DELAY_MS;
	for (let polls = 0; polls < MAX_POLLS; polls++) {
		let left = deadline - Date.now();
		if (left <= 0) break;
		if (renewLogin && left >= REFRESH_TIMEOUT_MS) {
			await readWithin(MAX_RENEW_MS, renewLogin);
			left = deadline - Date.now();
		}
		const read = await readWithin(Math.min(left, MAX_REQUEST_MS), (signal) => getImport(jobId, includeResults, signal));
		if ("networkError" in read) {
			if (!(read.timedOut && polls > 0 && left < MAX_DELAY_MS)) lastError = read.networkError;
		} else if (read.status >= 200 && read.status < 300) {
			if (read.data && isTerminalStatus(read.data.status)) return {
				ended: true,
				job: read.data
			};
			lastError = typeof read.data?.status === "string" ? void 0 : "the reply was not an import job";
		} else if (read.status >= 500 || read.status === 429) lastError = `HTTP ${read.status}`;
		else throw new Error(`Import job ${jobId} was queued, but its status could not be read: ${refusal(read.status)}`);
		const rest = deadline - Date.now();
		if (rest <= 0) break;
		await sleep(Math.min(delay, rest));
		delay = Math.min(delay * BACKOFF, MAX_DELAY_MS);
	}
	return {
		ended: false,
		lastError
	};
}
/**
* Run one request for at most `ms`: `signal` aborts it then, and one that does
* not listen is left behind. A failed request is a value.
*/
async function readWithin(ms, read) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), ms);
	const aborted = new Promise((_resolve, reject) => {
		controller.signal.addEventListener("abort", () => reject(/* @__PURE__ */ new Error("aborted")));
	});
	try {
		return await Promise.race([aborted, read(controller.signal)]);
	} catch (err) {
		const timedOut = controller.signal.aborted;
		return {
			timedOut,
			networkError: timedOut ? "the request timed out" : err instanceof Error ? err.message : String(err)
		};
	} finally {
		clearTimeout(timer);
	}
}
function refusal(status) {
	switch (status) {
		case 401: return "authentication failed. Check your token or run 'levr auth login'.";
		case 403: return "permission denied. Check your team access.";
		case 404: return "the job was not found.";
		default: return `HTTP ${status}.`;
	}
}

//#endregion
//#region src/commands/pushHandler.ts
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const DEFAULT_WAIT_TIMEOUT_SECONDS = 900;
/** The wait ended before the import did: not a success, and not a failure (1). */
const EXIT_STILL_RUNNING = 3;
function formatBytes(bytes) {
	if (bytes < 1024) return `${bytes}B`;
	const kb = bytes / 1024;
	if (kb < 1024) return `${kb.toFixed(1)}KB`;
	return `${(kb / 1024).toFixed(1)}MB`;
}
async function pushHandler(flags, file) {
	if (flags.verbose) this.logger.setVerbose(true);
	const waitTimeout = flags["wait-timeout"] ?? DEFAULT_WAIT_TIMEOUT_SECONDS;
	if (!Number.isFinite(waitTimeout) || !Number.isInteger(waitTimeout) || waitTimeout < 1) {
		this.logger.error("--wait-timeout must be a whole number of seconds, 1 or more.");
		this.process.exitCode = 1;
		return;
	}
	let auth;
	try {
		auth = await resolveToken();
	} catch (err) {
		this.logger.error(err instanceof Error ? err.message : "Authentication failed.");
		this.process.exitCode = 1;
		return;
	}
	configureClient(auth);
	const renew = loginRenewer(auth);
	let told;
	const renewLogin = () => renew().catch((err) => {
		if (err === told) return;
		told = err;
		const reason = err instanceof Error ? err.message : String(err);
		if (err instanceof TransientRefreshError) this.logger.debug(reason);
		else this.logger.warning(`Your login was not renewed, so this push goes on with the one it started with. ${reason}`);
	});
	if (flags.verbose) {
		this.logger.debug(`Auth: ${auth.type.toUpperCase()}`);
		this.logger.debug(`API:  ${getApiUrl()}`);
	}
	try {
		const ws = await resolveWorkspaceFor(auth, flags["workspace-id"]);
		if (ws) {
			client.setConfig({
				...client.getConfig(),
				workspaceId: ws.workspaceId
			});
			if (flags.verbose) this.logger.debug(`Workspace: ${ws.workspaceId} (${ws.source})`);
		} else if (flags.verbose) this.logger.debug("Workspace: the token's own");
	} catch (err) {
		this.logger.error(err instanceof Error ? err.message : "Workspace resolution failed.");
		this.process.exitCode = 1;
		return;
	}
	let fileStat;
	try {
		fileStat = statSync(file);
	} catch {
		this.logger.error(`File not found: ${file}`);
		this.process.exitCode = 1;
		return;
	}
	if (fileStat.size > MAX_FILE_SIZE) {
		const sizeMB = (fileStat.size / (1024 * 1024)).toFixed(1);
		this.logger.error(`File too large (${sizeMB}MB). Maximum is 50MB.`);
		this.process.exitCode = 1;
		return;
	}
	const teamId = getTeamId(flags["team-id"]);
	const sourceName = flags.source ?? getSourceOverride() ?? detectSource();
	let sourceOrigin;
	if (flags.source) sourceOrigin = "explicit";
	else if (getSourceOverride()) sourceOrigin = "LEVR_SOURCE";
	else if (sourceName) sourceOrigin = "auto-detected";
	const automationSourceId = flags["automation-source"] ?? getAutomationSourceIdOverride();
	const automationSourceOrigin = flags["automation-source"] ? "explicit" : automationSourceId ? "LEVR_AUTOMATION_SOURCE_ID" : void 0;
	if (!sourceName && !automationSourceId) {
		this.logger.error("Error: --source is required. Provide it explicitly with --source (or an existing source UUID with --automation-source), set the LEVR_SOURCE env var, or run in a supported CI environment for auto-detection.");
		this.logger.error("");
		this.logger.error("Example:");
		this.logger.error("  levr push results.xml --source backend-unit-tests");
		this.process.exitCode = 1;
		return;
	}
	if (automationSourceId && sourceName && sourceOrigin !== "auto-detected") this.logger.warning(`--automation-source (${automationSourceOrigin}) takes precedence; ignoring source name "${sourceName}" (${sourceOrigin}).`);
	const uploadTeamId = automationSourceId && !flags["team-id"] ? void 0 : teamId;
	const ciMeta = getCiMetadata();
	const outputResults = flags["output-results"];
	const artifactsDir = flags.artifacts;
	const includeResults = Boolean(outputResults || artifactsDir);
	const wait = Boolean(flags.wait) || includeResults;
	if (!wait && flags["wait-timeout"] !== void 0) this.logger.warning("--wait-timeout has no effect without --wait, --artifacts or --output-results.");
	if (flags.verbose) {
		this.logger.debug(`Team: ${uploadTeamId ?? (automationSourceId ? "(automation source's team)" : "(server default)")}`);
		this.logger.debug(`File: ${file} (${formatBytes(fileStat.size)})`);
		if (flags.format) this.logger.debug(`Format: ${flags.format}`);
		if (automationSourceId) this.logger.debug(`Automation source: ${automationSourceId} (${automationSourceOrigin})`);
		else if (sourceName) this.logger.debug(`Source: ${sourceName} (${sourceOrigin})`);
		if (ciMeta) {
			this.logger.debug(`CI detected: ${ciMeta.ci_provider?.replace(/_/g, " ") ?? "unknown"}`);
			if (ciMeta.branch) this.logger.debug(`Branch: ${ciMeta.branch}`);
			if (ciMeta.commit_sha) this.logger.debug(`Commit: ${ciMeta.commit_sha.slice(0, 7)}`);
			if (ciMeta.ci_build_id) this.logger.debug(`Build: ${ciMeta.ci_build_id}`);
		}
	}
	const fileName = basename(file);
	this.process.stdout.write(`Pushing ${fileName}...\n`);
	const spinner = ora({
		text: "Uploading...",
		stream: this.process.stdout
	}).start();
	try {
		const fileBuffer = readFileSync(file);
		const fileObj = new File([fileBuffer], fileName);
		const deadline = Date.now() + waitTimeout * 1e3;
		let result = await uploadImport({
			teamId: uploadTeamId,
			file: fileObj,
			fileName,
			format: flags.format,
			runName: flags["run-name"],
			...automationSourceId ? { automationSourceId } : { automationSource: sourceName },
			importMetadata: ciMeta,
			includeResults
		});
		if (!isTerminalStatus(result?.status)) {
			const jobId = result?.id;
			if (!jobId) throw new Error("The server did not name the import it queued. Check the source in Levr before you push again.");
			const statusPath = result.status_url ?? `/v1/imports/${jobId}`;
			const statusUrl = /^https?:\/\//.test(statusPath) ? statusPath : `${getApiUrl()}${statusPath}`;
			if (!wait) {
				spinner.stop();
				this.process.stdout.write(`\nImport queued: job ${jobId}\n  Status:   ${statusUrl}\n`);
				return;
			}
			spinner.text = "Waiting for the import to finish...";
			const waited = await waitForImport(jobId, {
				includeResults,
				deadline,
				renewLogin
			});
			if (!waited.ended) {
				spinner.stop();
				this.logger.warning(waited.lastError ? `Import not confirmed: job ${jobId}, ${statusUrl}` : `Import still running: job ${jobId}, ${statusUrl}`);
				if (artifactsDir) this.logger.warning("The artifacts were not uploaded.");
				if (outputResults) this.logger.warning(`${outputResults} was not written.`);
				if (waited.lastError) this.logger.warning(`The last status check failed: ${waited.lastError}`);
				this.process.exitCode = EXIT_STILL_RUNNING;
				return;
			}
			result = waited.job;
		}
		spinner.stop();
		if (result?.status === "failed") {
			const msg = result.error?.message ?? "Import failed on the server.";
			this.logger.error(msg);
			this.process.exitCode = 1;
			return;
		}
		this.process.stdout.write("\nImport completed!\n\n");
		if (result) {
			if (result.team_id) this.process.stdout.write(`  Team:     ${result.team_id}\n`);
			if (result.format) this.process.stdout.write(`  Format:   ${result.format}\n`);
			if (automationSourceId) this.process.stdout.write(`  Source:   ${result.automation_source_name ?? automationSourceId} (${automationSourceOrigin})\n`);
			else if (sourceName) this.process.stdout.write(`  Source:   ${sourceName}${sourceOrigin ? ` (${sourceOrigin})` : ""}\n`);
			if (result.result?.stats) {
				const { tests_created, tests_updated } = result.result.stats;
				this.process.stdout.write(`  Tests:    ${tests_created} created, ${tests_updated} updated\n`);
			}
			if (result.result?.run_id) {
				this.process.stdout.write(`  Run:      ${result.result.run_id}\n`);
				if (result.result.stats) {
					const s = result.result.stats;
					this.process.stdout.write(`  Results:  ${s.passed} passed, ${s.failed} failed, ${s.errored} errored, ${s.skipped} skipped\n`);
				}
			}
			if (result.status === "completed_with_warnings" && result.result?.warnings?.length) {
				this.process.stdout.write("\n");
				const warnings = result.result.warnings;
				for (const w of warnings) this.logger.warning(`${w.message} (${w.count})`);
			}
			if (ciMeta) {
				const prettyProvider = ciMeta.ci_provider?.replace(/_/g, " ") ?? "CI";
				const ciLabel = ciMeta.ci_build_id ? `${prettyProvider} #${ciMeta.ci_build_id}` : prettyProvider;
				this.process.stdout.write(`  CI:       ${ciLabel}\n`);
			}
			if (includeResults) await handleResultArtifacts(this, result, {
				outputResults,
				artifactsDir,
				reportFile: file,
				renewLogin
			});
			if (flags.verbose && result.result?.stats) {
				const s = result.result.stats;
				this.process.stdout.write("\n  Details:\n");
				this.process.stdout.write(`    Results:     ${s.passed} passed, ${s.failed} failed, ${s.errored} errored, ${s.skipped} skipped\n`);
				if (s.pending || s.todo || s.flaky) this.process.stdout.write(`                 ${s.pending} pending, ${s.todo} todo, ${s.flaky} flaky\n`);
				if (s.suites_created || s.suites_updated) this.process.stdout.write(`    Suites:      ${s.suites_created} created, ${s.suites_updated} updated\n`);
				if (s.tests_created || s.tests_updated) this.process.stdout.write(`    Tests:       ${s.tests_created} created, ${s.tests_updated} updated\n`);
				if (s.results_created || s.results_updated) this.process.stdout.write(`    Run results: ${s.results_created} created, ${s.results_updated} updated\n`);
				if (s.labels_created || s.label_assignments_created) this.process.stdout.write(`    Labels:      ${s.labels_created} created, ${s.label_assignments_created} assignments\n`);
			}
		}
	} catch (err) {
		spinner.stop();
		this.logger.error(err instanceof Error ? err.message : "Upload failed.");
		this.process.exitCode = 1;
	}
}
/**
* ENG-6164: write the results file and upload the report's artifacts.
* fail_fallback(warn) throughout — nothing here changes the push exit code
* (DD5, ENG-591): every problem becomes a warning or a summary count.
*/
async function handleResultArtifacts(ctx, result, options) {
	const results = result.result?.results ?? [];
	if (options.outputResults) try {
		writeFileSync(options.outputResults, `${JSON.stringify(results, null, 2)}\n`);
		ctx.process.stdout.write(`  Results:  ${results.length} written to ${options.outputResults}\n`);
	} catch (err) {
		ctx.logger.warning(`Could not write ${options.outputResults}: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (options.artifactsDir) try {
		const summary = await uploadReportArtifacts({
			results,
			artifactsDir: resolve(options.artifactsDir),
			reportDir: dirname(resolve(options.reportFile)),
			renewLogin: options.renewLogin,
			onProblem: (path$1, outcome) => {
				const why = outcome === "rejected" ? "outside the working directory" : outcome.status === "skipped" ? "larger than 50 MiB" : "message" in outcome ? outcome.message : outcome.status;
				ctx.logger.debug(`artifact ${path$1}: ${why}`);
			}
		});
		const line = formatArtifactSummary(summary);
		if (summary.skipped + summary.missing + summary.rejected + summary.failed > 0) ctx.logger.warning(line);
		else ctx.process.stdout.write(`  ${line}\n`);
	} catch (err) {
		ctx.logger.warning(`Artifact upload stopped: ${err instanceof Error ? err.message : String(err)}`);
	}
}

//#endregion
export { pushHandler };