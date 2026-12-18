import { client } from "./dist-B7I1oxhj.js";

//#region ../sdk-public/dist/gen/issue/functions.js
/** GET /v1/issue */
const issueFindAllV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue",
		...options
	});
};

//#endregion
export { issueFindAllV1 };