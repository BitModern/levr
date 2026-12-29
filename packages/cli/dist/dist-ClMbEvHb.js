//#region ../sdk-public/dist/runtime/client.js
function createInterceptorManager() {
	const _fns = [];
	return {
		_fns,
		use(fn) {
			_fns.push(fn);
		},
		eject(fn) {
			const idx = _fns.indexOf(fn);
			if (idx !== -1) _fns[idx] = void 0;
		}
	};
}
function buildPath(urlTemplate, pathParams) {
	if (!pathParams) return urlTemplate;
	return urlTemplate.replace(/\{(\w+)\}/g, (_, key) => {
		const val = pathParams[key];
		if (val === void 0) return `{${key}}`;
		const str = typeof val === "object" && val !== null ? JSON.stringify(val) : String(val);
		return encodeURIComponent(str);
	});
}
function buildQuery(query) {
	if (!query) return "";
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(query)) {
		if (value === null || value === void 0) continue;
		if (Array.isArray(value)) {
			for (const item of value) if (item !== null && item !== void 0) params.append(key, String(item));
		} else if (typeof value === "object") params.append(key, JSON.stringify(value));
		else params.append(key, String(value));
	}
	const str = params.toString();
	return str ? `?${str}` : "";
}
async function setAuthHeader(headers, config, security) {
	if (!security?.length || !config.auth) return;
	const scheme = security[0];
	if (!scheme) return;
	let token;
	if (typeof config.auth === "function") token = await config.auth(scheme);
	else token = config.auth;
	if (token) {
		const prefix = token.startsWith("Bearer ") ? "" : "Bearer ";
		headers.set("Authorization", `${prefix}${token}`);
	}
}
function createClient(initialConfig = {}) {
	let _config = { ...initialConfig };
	const interceptors = {
		request: createInterceptorManager(),
		response: createInterceptorManager(),
		error: createInterceptorManager()
	};
	const getConfig = () => ({ ..._config });
	const setConfig = (config) => {
		_config = { ...config };
		return getConfig();
	};
	const request = async (options) => {
		const fetchFn = _config.fetch ?? globalThis.fetch;
		const url = `${(typeof _config.baseUrl === "function" ? _config.baseUrl() : _config.baseUrl) ?? ""}${buildPath(options.url, options.path)}${buildQuery(options.query)}`;
		const headers = new Headers();
		if (_config.headers) for (const [k, v] of Object.entries(_config.headers)) headers.set(k, v);
		if (options.headers) for (const [k, v] of Object.entries(options.headers)) headers.set(k, v);
		if (_config.workspaceId) {
			if (!headers.has("Workspace-Id")) headers.set("Workspace-Id", _config.workspaceId);
		}
		await setAuthHeader(headers, _config, options.security);
		let body;
		if (options.body !== void 0) if (options.bodySerializer) {
			const serialized = options.bodySerializer(options.body);
			if (serialized instanceof FormData) {
				body = serialized;
				headers.delete("Content-Type");
			} else body = serialized;
		} else if (options.body instanceof FormData) {
			body = options.body;
			headers.delete("Content-Type");
		} else {
			body = JSON.stringify(options.body);
			if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
		}
		else headers.delete("Content-Type");
		if (options.requestValidator) await options.requestValidator(options);
		let req = new Request(url, {
			method: options.method ?? "GET",
			headers,
			body,
			redirect: "follow",
			credentials: "include"
		});
		for (const fn of interceptors.request._fns) if (fn) req = await fn(req, options);
		let response = await fetchFn(req);
		for (const fn of interceptors.response._fns) if (fn) response = await fn(response, req, options);
		const result = {
			request: req,
			response
		};
		if (response.ok) {
			if (response.status === 204 || response.headers.get("Content-Length") === "0") return {
				ok: true,
				data: {},
				error: void 0,
				...result
			};
			const parseAs = options.parseAs ?? "json";
			let data;
			if (parseAs === "stream") return {
				ok: true,
				data: response.body,
				error: void 0,
				...result
			};
			if (parseAs === "auto" || parseAs === "json") if ((response.headers.get("Content-Type") ?? "").includes("json")) data = await response.json();
			else data = await response.text();
			else data = await response[parseAs]();
			if (parseAs === "json" && options.responseTransformer) data = await options.responseTransformer(data);
			return {
				ok: true,
				data,
				error: void 0,
				...result
			};
		}
		const textError = await response.text();
		let jsonError;
		try {
			jsonError = JSON.parse(textError);
		} catch {}
		let error = jsonError ?? textError;
		for (const fn of interceptors.error._fns) if (fn) error = await fn(error, response, req, options);
		error = error || {};
		if (options.throwOnError) throw error;
		return {
			ok: false,
			data: void 0,
			error,
			...result
		};
	};
	return {
		getConfig,
		setConfig,
		request,
		get: (options) => request({
			...options,
			method: "GET"
		}),
		post: (options) => request({
			...options,
			method: "POST"
		}),
		put: (options) => request({
			...options,
			method: "PUT"
		}),
		patch: (options) => request({
			...options,
			method: "PATCH"
		}),
		delete: (options) => request({
			...options,
			method: "DELETE"
		}),
		interceptors
	};
}

//#endregion
//#region ../sdk-public/dist/runtime/index.js
const defaultConfig = { baseUrl: "https://api.levr.one" };
const client = createClient(defaultConfig);

//#endregion
//#region ../sdk-public/dist/gen/issue-gate-verification/functions.js
/** GET /v1/issue/{id}/gate-status */
const issueGateVerificationGateStatusV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/gate-status",
		...options
	});
};
/** GET /v1/issue/{id}/gate-file */
const issueGateVerificationGateFileV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/gate-file",
		...options
	});
};
/** POST /v1/issue/{id}/verify-gates */
const issueGateVerificationVerifyGatesV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/verify-gates",
		...options
	});
};
/** POST /v1/issue/{id}/gate-results */
const issueGateVerificationReportGateResultsV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/gate-results",
		...options
	});
};
/** GET /v1/issue/{id}/ux-flow-input */
const issueGateVerificationUxFlowInputV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/ux-flow-input",
		...options
	});
};
/** POST /v1/issue/{id}/gate-claims */
const issueGateVerificationClaimGateAttemptV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/gate-claims",
		...options
	});
};
/** POST /v1/issue/{id}/gate-claims/release */
const issueGateVerificationReleaseGateClaimV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/gate-claims/release",
		...options
	});
};
/** POST /v1/issue/deploy-gates */
const issueGateVerificationDeployGatesV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/deploy-gates",
		...options
	});
};

//#endregion
export { client, createClient, issueGateVerificationClaimGateAttemptV1, issueGateVerificationDeployGatesV1, issueGateVerificationGateFileV1, issueGateVerificationGateStatusV1, issueGateVerificationReleaseGateClaimV1, issueGateVerificationReportGateResultsV1, issueGateVerificationUxFlowInputV1, issueGateVerificationVerifyGatesV1 };