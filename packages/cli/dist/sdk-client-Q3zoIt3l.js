import { version } from "./package-C2xTLT-e.js";
import { client, createClient } from "./dist-ClMbEvHb.js";
import { getApiUrl } from "./env-uauulv-y.js";
import { detectCiEnvironment } from "./dist-Cq3RR4n9.js";

//#region ../sdk-public/dist/gen/attachment-upload/functions.js
/** POST /v1/attachment/upload */
const attachmentUploadUploadV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/attachment/upload",
		bodySerializer: (body) => {
			const fd = new FormData();
			if (body && typeof body === "object") for (const [k, v] of Object.entries(body)) {
				if (v == null) continue;
				fd.append(k, v instanceof Blob ? v : String(v));
			}
			return fd;
		},
		...options
	});
};

//#endregion
//#region ../sdk-public/dist/gen/auth/functions.js
/** GET /v1/auth/profile */
const authGetProfileV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/auth/profile",
		...options
	});
};
/** GET /v1/auth/sites */
const authGetSitesV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/auth/sites",
		...options
	});
};

//#endregion
//#region ../sdk-public/dist/gen/comment-issue/functions.js
/** POST /v1/comment-issue */
const commentIssueCreateV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/comment-issue",
		...options
	});
};

//#endregion
//#region ../sdk-public/dist/gen/comment-run/functions.js
/** POST /v1/comment-run */
const commentRunCreateV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/comment-run",
		...options
	});
};

//#endregion
//#region ../sdk-public/dist/gen/comment-test/functions.js
/** POST /v1/comment-test */
const commentTestCreateV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/comment-test",
		...options
	});
};

//#endregion
//#region ../sdk-public/dist/gen/import/functions.js
/** POST /v1/imports */
const importCreateV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/imports",
		bodySerializer: (body) => {
			const fd = new FormData();
			if (body && typeof body === "object") for (const [k, v] of Object.entries(body)) {
				if (v == null) continue;
				fd.append(k, v instanceof Blob ? v : String(v));
			}
			return fd;
		},
		...options
	});
};
/** GET /v1/imports/{id} */
const importFindOneV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/imports/{id}",
		...options
	});
};

//#endregion
//#region ../sdk-public/dist/gen/run-api/functions.js
/** PATCH /v1/run/run-result-variant/{runResultVariantId} */
const runApiUpdateRunResultVariantByIdV1 = (options) => {
	return (options?.client ?? client).patch({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/run/run-result-variant/{runResultVariantId}",
		...options
	});
};

//#endregion
//#region src/utils/ci-detect.ts
/**
* Auto-detect source name from CI environment.
* Returns undefined if not running in CI.
*/
function detectSource() {
	const ci = detectCiEnvironment();
	if (!ci) return void 0;
	const jobName = process.env["GITHUB_WORKFLOW"] ?? ci.ci_job_name;
	const repo = ci.repository_slug?.split("/").pop();
	if (repo && jobName) return `${repo}/${jobName}`;
	if (jobName) return jobName;
	if (repo) return repo;
	return ci.ci_provider;
}
/**
* Get normalized CI metadata for the import endpoint.
* Field names match `run_context` columns so the backend can
* map them directly to structured columns.
*
* Returns undefined if not running in CI.
*/
function getCiMetadata() {
	return detectCiEnvironment() ?? void 0;
}

//#endregion
//#region src/utils/sdk-client.ts
/**
* Configure the SDK client with the resolved auth token and API URL.
*
* The User-Agent names the CLI and its CI provider (ENG-19971, plan
* ENG-19968 D2): `levr-cli/<version> (ci=<ci_provider>|local)`, the provider
* from getCiMetadata() (`generic_ci` when only CI=true is set), `local` off
* CI. Staff analytics reads it to classify CI pushes as automated; it is
* never used for auth.
*/
function configureClient(auth, workspaceId) {
	const ci = getCiMetadata()?.ci_provider ?? "local";
	client.setConfig({
		baseUrl: getApiUrl(),
		auth: () => auth.token,
		workspaceId,
		headers: { "User-Agent": `levr-cli/${version} (ci=${ci})` }
	});
}
/**
* Upload a test result file via the generated SDK function.
* importCreateV1 handles auth, FormData serialization, and Content-Type automatically.
*
* Note: requestValidator is disabled because the generated Zod schema types
* `file` as z.string() (from OpenAPI `format: binary`) but we pass a File object.
* The server validates the actual multipart payload.
*
* `Prefer: respond-async` asks for a reply as soon as the import is queued. A
* server older than the queue ignores it and replies with the finished import.
*/
async function uploadImport(options) {
	const result = await importCreateV1({
		body: {
			file: options.file,
			team_id: options.teamId,
			format: options.format,
			run_name: options.runName,
			automation_source: options.automationSource,
			automation_source_id: options.automationSourceId,
			import_metadata: options.importMetadata ? JSON.stringify(options.importMetadata) : void 0,
			include_results: options.includeResults ? true : void 0
		},
		headers: { Prefer: "respond-async" },
		requestValidator: void 0
	});
	if (result.error) {
		const status = result.response?.status;
		switch (status) {
			case 401: throw new Error("Authentication failed. Check your token or run 'levr auth login'.");
			case 403: throw new Error("Permission denied. Check your team access.");
			case 404: throw new Error(tryReadMessage(result.error) ?? "Not found. Check --automation-source and --team-id.");
			case 422: throw new Error("File could not be processed. Check the file format.");
			case 429: throw new Error("Rate limited. Please try again later.");
			default: throw new Error(`Import failed (${String(status ?? "unknown")}): ${JSON.stringify(result.error)}`);
		}
	}
	return result.data;
}
async function getImport(id, includeResults, signal) {
	const config = client.getConfig();
	const fetchFn = config.fetch ?? fetch;
	const result = await importFindOneV1({
		path: { id },
		query: includeResults ? { include_results: true } : void 0,
		client: createClient({
			...config,
			fetch: (input, init) => fetchFn(input, {
				...init,
				signal
			})
		})
	});
	return {
		status: result.response?.status ?? 0,
		data: result.data,
		error: result.error
	};
}
function tryReadMessage(err) {
	if (err && typeof err === "object" && "message" in err) {
		const m = err.message;
		return typeof m === "string" ? m : void 0;
	}
}
async function uploadAttachment(body) {
	const result = await attachmentUploadUploadV1({
		body,
		requestValidator: void 0
	});
	return {
		status: result.response?.status ?? 0,
		data: result.data,
		error: result.error
	};
}
/**
* Server-side append to an execution result's actual_result, addressed by
* the variant id alone (ENG-6161 PATCH /v1/run/run-result-variant/:id). Never
* a read-modify-write: the server appends.
*/
async function appendActualResult(runResultVariantId, text) {
	const result = await runApiUpdateRunResultVariantByIdV1({
		path: { runResultVariantId },
		body: { append_actual_result: text },
		requestValidator: void 0
	});
	if (result.error) throw new Error(`Append failed (${String(result.response?.status ?? "unknown")}): ${tryReadMessage(result.error) ?? JSON.stringify(result.error)}`);
}
/** A NEW comment on an issue, test or run (append-only; ENG-6164 --embed). */
async function createComment(target, targetId, body) {
	const result = target === "issue" ? await commentIssueCreateV1({
		body: {
			issue_id: targetId,
			body
		},
		requestValidator: void 0
	}) : target === "test" ? await commentTestCreateV1({
		body: {
			test_id: targetId,
			body
		},
		requestValidator: void 0
	}) : await commentRunCreateV1({
		body: {
			run_id: targetId,
			body
		},
		requestValidator: void 0
	});
	if (result.error) throw new Error(`Comment failed (${String(result.response?.status ?? "unknown")}): ${tryReadMessage(result.error) ?? JSON.stringify(result.error)}`);
}

//#endregion
export { appendActualResult, attachmentUploadUploadV1, authGetProfileV1, authGetSitesV1, commentIssueCreateV1, commentRunCreateV1, commentTestCreateV1, configureClient, createComment, detectSource, getCiMetadata, getImport, importCreateV1, importFindOneV1, runApiUpdateRunResultVariantByIdV1, uploadAttachment, uploadImport };