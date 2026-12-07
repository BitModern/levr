import { client } from "./sdk-client-BG1UYFUO.js";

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
export { gateBindingTransferExportConfigV1, gateBindingTransferImportConfigV1 };